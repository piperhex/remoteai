#include "nvenc.hpp"
#include <bit>

namespace desktop {
namespace {
void require_nv(NVENCSTATUS status, const char* action) {
    if (status != NV_ENC_SUCCESS)
        throw std::runtime_error(std::string(action) + " failed (" + std::to_string(status) + ")");
}

void color_space(NV_ENC_CONFIG_H264_VUI_PARAMETERS& vui) {
    vui.videoSignalTypePresentFlag = 1;
    vui.videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
    vui.videoFullRangeFlag = 0;
    vui.colourDescriptionPresentFlag = 1;
    vui.colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT709;
    vui.transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
    vui.colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT709;
}

void configure_format(NV_ENC_CONFIG& settings, VideoCodec codec) {
    if (codec == VideoCodec::H265) {
        settings.profileGUID = NV_ENC_HEVC_PROFILE_MAIN_GUID;
        auto& hevc = settings.encodeCodecConfig.hevcConfig;
        hevc.idrPeriod = settings.gopLength;
        hevc.repeatSPSPPS = 1;
        hevc.outputPictureTimingSEI = 1;
        hevc.chromaFormatIDC = 1;
        hevc.sliceMode = 3;
        hevc.sliceModeData = 1;
        hevc.maxCUSize = NV_ENC_HEVC_CUSIZE_32x32;
        color_space(hevc.hevcVUIParameters);
    } else {
        settings.profileGUID = NV_ENC_H264_PROFILE_BASELINE_GUID;
        auto& avc = settings.encodeCodecConfig.h264Config;
        avc.idrPeriod = settings.gopLength;
        avc.repeatSPSPPS = 1;
        avc.outputPictureTimingSEI = 1;
        avc.chromaFormatIDC = 1;
        avc.sliceMode = 3;
        avc.sliceModeData = 1;
        avc.entropyCodingMode = NV_ENC_H264_ENTROPY_CODING_MODE_CAVLC;
        color_space(avc.h264VUIParameters);
        // Explicitly signal zero reorder depth for this I/P stream. Without
        // the restriction some WebCodecs decoders buffer frames at each IDR.
        avc.h264VUIParameters.bitstreamRestrictionFlag = 1;
    }
}

void rate(NV_ENC_RC_PARAMS& rc, int bitrate) {
    rc.averageBitRate = bitrate;
    rc.maxBitRate = bitrate;
    rc.vbvBufferSize = bitrate / 2;
}
}

Nvenc::Nvenc(const Config& config)
    : quality({config.width, config.height}, config.codec == VideoCodec::H265 ? 32 : 16) {}

Nvenc::~Nvenc() {
    // Construction and mid-stream failures release just the resources acquired so far.
    if (locked) api.nvEncUnlockBitstream(session, output);
    if (mapped) api.nvEncUnmapInputResource(session, mapped);
    if (registered) api.nvEncUnregisterResource(session, registered);
    if (output) api.nvEncDestroyBitstreamBuffer(session, output);
    if (session) api.nvEncDestroyEncoder(session);
    if (library) FreeLibrary(library);
}

void Nvenc::open(ID3D11Device* device, const Config& config) {
    // Only the installed display driver supplies this DLL, including in the SYSTEM worker.
    library = LoadLibraryExW(L"nvEncodeAPI64.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) throw std::runtime_error("NVENC driver unavailable");
    auto create = std::bit_cast<decltype(&NvEncodeAPICreateInstance)>(
        GetProcAddress(library, "NvEncodeAPICreateInstance"));
    if (!create) throw std::runtime_error("NVENC API unavailable");
    api.version = NV_ENCODE_API_FUNCTION_LIST_VER;
    require_nv(create(&api), "NVENC API");
    NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS request{};
    request.version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER;
    request.apiVersion = NVENCAPI_VERSION;
    request.deviceType = NV_ENC_DEVICE_TYPE_DIRECTX;
    request.device = device;
    require_nv(api.nvEncOpenEncodeSessionEx(&request, &session), "NVENC session");
    configure(config);
    require_nv(api.nvEncInitializeEncoder(session, &init), "NVENC initialization");
    buffers(device);
}

void Nvenc::configure(const Config& config) {
    init.version = NV_ENC_INITIALIZE_PARAMS_VER;
    init.encodeGUID = config.codec == VideoCodec::H265 ? NV_ENC_CODEC_HEVC_GUID : NV_ENC_CODEC_H264_GUID;
    init.presetGUID = NV_ENC_PRESET_P1_GUID;
    init.tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY;
    init.encodeWidth = init.darWidth = config.width;
    init.encodeHeight = init.darHeight = config.height;
    init.frameRateNum = config.fps;
    init.frameRateDen = 1;
    init.enablePTD = 1;
    NV_ENC_PRESET_CONFIG preset{};
    preset.version = NV_ENC_PRESET_CONFIG_VER;
    preset.presetCfg.version = NV_ENC_CONFIG_VER;
    require_nv(api.nvEncGetEncodePresetConfigEx(session, init.encodeGUID, init.presetGUID, init.tuningInfo,
        &preset), "NVENC preset");
    settings = preset.presetCfg;
    settings.version = NV_ENC_CONFIG_VER;
    settings.frameIntervalP = 1;
    settings.frameFieldMode = NV_ENC_PARAMS_FRAME_FIELD_MODE_FRAME;
    settings.gopLength = config.fps * 2;
    configure_format(settings, config.codec);
    auto& rc = settings.rcParams;
    rc.rateControlMode = NV_ENC_PARAMS_RC_VBR;
    // Match the bundled FFmpeg wrapper's single-pass VBR starting point.
    rc.multiPass = NV_ENC_MULTI_PASS_DISABLED;
    rc.enableInitialRCQP = 1;
    rc.initialRCQP = {26, 26, 26};
    rc.enableLookahead = 0;
    rc.lookaheadDepth = 0;
    rc.enableAQ = 0;
    rc.enableTemporalAQ = 0;
    rc.zeroReorderDelay = 1;
    rc.qpMapMode = NV_ENC_QP_MAP_DELTA;
    rate(rc, config.bitrate);
    quality.rate(config.bitrate, config.fps);
    init.encodeConfig = &settings;
}

void Nvenc::buffers(ID3D11Device* device) {
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = init.encodeWidth;
    desc.Height = init.encodeHeight;
    desc.Format = DXGI_FORMAT_NV12;
    desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET;
    if (FAILED(device->CreateTexture2D(&desc, nullptr, surface.put())))
        throw std::runtime_error("NVENC texture unavailable");
    NV_ENC_REGISTER_RESOURCE input{};
    input.version = NV_ENC_REGISTER_RESOURCE_VER;
    input.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX;
    input.width = desc.Width;
    input.height = desc.Height;
    input.resourceToRegister = surface.get();
    input.bufferFormat = NV_ENC_BUFFER_FORMAT_NV12;
    input.bufferUsage = NV_ENC_INPUT_IMAGE;
    require_nv(api.nvEncRegisterResource(session, &input), "NVENC register texture");
    registered = input.registeredResource;
    NV_ENC_CREATE_BITSTREAM_BUFFER bitstream{};
    bitstream.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
    require_nv(api.nvEncCreateBitstreamBuffer(session, &bitstream), "NVENC output");
    output = bitstream.bitstreamBuffer;
}

void Nvenc::reconfigure(const Config& config) {
    init.frameRateNum = config.fps;
    rate(settings.rcParams, config.bitrate);
    NV_ENC_RECONFIGURE_PARAMS update{};
    update.version = NV_ENC_RECONFIGURE_PARAMS_VER;
    update.reInitEncodeParams = init;
    update.forceIDR = 1;
    require_nv(api.nvEncReconfigureEncoder(session, &update), "NVENC reconfiguration");
    quality.rate(config.bitrate, config.fps);
}

std::span<const uint8_t> Nvenc::encode(const DamageRegions& damage, uint64_t timestamp, bool intra) {
    NV_ENC_MAP_INPUT_RESOURCE input{};
    input.version = NV_ENC_MAP_INPUT_RESOURCE_VER;
    input.registeredResource = registered;
    require_nv(api.nvEncMapInputResource(session, &input), "NVENC map texture");
    mapped = input.mappedResource;
    NV_ENC_PIC_PARAMS picture{};
    picture.version = NV_ENC_PIC_PARAMS_VER;
    picture.inputBuffer = mapped;
    picture.inputWidth = init.encodeWidth;
    picture.inputHeight = init.encodeHeight;
    picture.bufferFmt = input.mappedBufferFmt;
    picture.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
    picture.outputBitstream = output;
    picture.frameIdx = index++;
    picture.inputTimeStamp = timestamp;
    if (intra) {
        picture.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR;
        last_idr = picture.frameIdx;
    } else {
        const auto deltas = quality.build(damage);
        picture.qpDeltaMap = deltas.data();
        picture.qpDeltaMapSize = static_cast<uint32_t>(deltas.size());
    }
    require_nv(api.nvEncEncodePicture(session, &picture), "NVENC submit");
    receive();
    if (picture.qpDeltaMapSize) ++weighted;
    return bytes;
}

void Nvenc::receive() {
    NV_ENC_LOCK_BITSTREAM result{};
    result.version = NV_ENC_LOCK_BITSTREAM_VER;
    result.outputBitstream = output;
    require_nv(api.nvEncLockBitstream(session, &result), "NVENC lock output");
    locked = true;
    if (!result.bitstreamBufferPtr || !result.bitstreamSizeInBytes || result.bitstreamSizeInBytes > max_packet)
        throw std::runtime_error("invalid NVENC output");
    // Release both driver resources before writing to the potentially blocked output pipe.
    const auto data = static_cast<const uint8_t*>(result.bitstreamBufferPtr);
    bytes.assign(data, data + result.bitstreamSizeInBytes);
    require_nv(api.nvEncUnlockBitstream(session, output), "NVENC unlock output");
    locked = false;
    require_nv(api.nvEncUnmapInputResource(session, mapped), "NVENC unmap texture");
    mapped = nullptr;
}
}
