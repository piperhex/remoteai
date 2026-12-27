// Offline D3D11 input for comparing the actual encoders. No monitor or window is opened.
#include "video.hpp"
#include "duplication_damage.hpp"
#include <charconv>
#include <cstdio>
#include <fcntl.h>
#include <io.h>
#include <string_view>

namespace desktop {
namespace {
constexpr int width = 2560, height = 1440, pitch = width * 4, frames = 60, step = 7;
constexpr Extent size{width, height};

Com<ID3D11Texture2D> make_surface(ID3D11Device* device, const uint8_t* source) {
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = width;
    desc.Height = height;
    desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
    desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
    desc.BindFlags = D3D11_BIND_RENDER_TARGET;
    D3D11_SUBRESOURCE_DATA input{source, pitch, 0};
    Com<ID3D11Texture2D> texture;
    winrt::check_hresult(device->CreateTexture2D(&desc, &input, texture.put()));
    return texture;
}

void run(Encoder& encoder, std::string_view mode, std::string_view scene) {
    std::vector<uint8_t> image(pitch * (height + step * frames));
    if (std::fread(image.data(), 1, image.size(), stdin) != image.size())
        throw std::runtime_error("incomplete ROI input");
    const auto texture = make_surface(encoder.gpu(), image.data());
    Com<ID3D11DeviceContext> context;
    encoder.gpu()->GetImmediateContext(context.put());
    const bool full = scene == "full";
    const D3D11_BOX box = full ? D3D11_BOX{0, 0, 0, width, height, 1} : D3D11_BOX{1728, 928, 0, 2528, 1152, 1};
    const DuplicationSurface display{size, DXGI_MODE_ROTATION_IDENTITY};
    const RECT dirty{LONG(box.left), LONG(box.top), LONG(box.right), LONG(box.bottom)};
    DamageGate gate(30);
    std::array<double, frames> elapsed{};
    for (int i = 0; i < frames; ++i) {
        const int offset = scene == "redraw" ? (i * 37) % (step * frames) : i * step;
        const auto* pixels = image.data() + (box.top + offset) * pitch + box.left * 4;
        context->UpdateSubresource(texture.get(), 0, &box, pixels, pitch, 0);
        const auto start = Clock::now();
        display.add(gate, dirty);
        encoder.submit(texture.get(), gate.regions());
        elapsed[i] = std::chrono::duration<double, std::milli>(Clock::now() - start).count();
        gate.submitted(start, mode == "roi" && encoder.tracks_regions());
        if (mode != "ffmpeg" && !encoder.supports_regions()) throw std::runtime_error("NVENC ROI unavailable");
    }
    std::sort(elapsed.begin(), elapsed.end());
    std::fprintf(stderr, "regionFrames=%u\n", encoder.region_frames());
    std::fprintf(stderr, "submitMedian=%.3f submitP95=%.3f\n", elapsed[frames / 2], elapsed[frames * 95 / 100 - 1]);
}

int bitrate(std::string_view input) {
    int value = 0;
    const auto result = std::from_chars(input.data(), input.data() + input.size(), value);
    if (result.ec != std::errc{} || result.ptr != input.data() + input.size() || value < 200 || value > 32000)
        throw std::runtime_error("invalid kbps");
    return value * 1000;
}
}
}

int main(int argc, char** argv) {
    using namespace desktop;
    try {
        if (argc != 5) throw std::runtime_error("expected codec, mode, scene and kbps");
        const std::string_view codec(argv[1]), mode(argv[2]), scene(argv[3]);
        if ((codec != "h264" && codec != "h265") || (mode != "ffmpeg" && mode != "neutral" && mode != "roi")
            || (scene != "scroll" && scene != "redraw" && scene != "full"))
            throw std::runtime_error("invalid ROI fixture settings");
        _setmode(_fileno(stdin), _O_BINARY);
        _setmode(_fileno(stdout), _O_BINARY);
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        av_log_set_level(AV_LOG_ERROR);
        Config config{width, height, 30, bitrate(argv[4]), nullptr, CaptureBackend::Wgc, nullptr,
            codec == "h265" ? VideoCodec::H265 : VideoCodec::H264};
        Encoder encoder(config, mode == "ffmpeg" ? EncoderPolicy::FFmpeg : EncoderPolicy::Automatic);
        run(encoder, mode, scene);
        return 0;
    } catch (const std::exception& error) {
        std::fprintf(stderr, "ROI fixture: %s\n", error.what());
        return 1;
    }
}
