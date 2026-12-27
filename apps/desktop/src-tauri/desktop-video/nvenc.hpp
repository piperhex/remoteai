#pragma once
#include "video.hpp"
#include "quality_map.hpp"
#include <nvEncodeAPI.h>

namespace desktop {
// Synchronous D3D11 input with no reorder or lookahead. The driver finishes
// reading the single registered texture before it can be reused by the scaler.
class Nvenc {
    HMODULE library = nullptr;
    NV_ENCODE_API_FUNCTION_LIST api{};
    void* session = nullptr;
    NV_ENC_INITIALIZE_PARAMS init{};
    NV_ENC_CONFIG settings{};
    Com<ID3D11Texture2D> surface;
    NV_ENC_REGISTERED_PTR registered = nullptr;
    NV_ENC_INPUT_PTR mapped = nullptr;
    NV_ENC_OUTPUT_PTR output = nullptr;
    bool locked = false;
    uint32_t index = 0, last_idr = 0, weighted = 0;
    QualityMap quality;
    std::vector<uint8_t> bytes;
    void configure(const Config& config);
    void buffers(ID3D11Device* device);
    void receive();
public:
    explicit Nvenc(const Config& config);
    ~Nvenc();
    Nvenc(const Nvenc&) = delete;
    Nvenc& operator=(const Nvenc&) = delete;
    void open(ID3D11Device* device, const Config& config);
    void reconfigure(const Config& config);
    ID3D11Texture2D* texture() const { return surface.get(); }
    bool tracks_regions() const { return quality.enabled(); }
    // A live FPS increase may reach the original GOP boundary before the wall-clock IDR.
    bool refresh_due() const { return index - last_idr >= settings.gopLength; }
    uint32_t region_frames() const { return weighted; }
    std::span<const uint8_t> encode(const DamageRegions& damage, uint64_t timestamp, bool intra);
};
}
