#pragma once
#include "regions.hpp"
#include <cstdint>
#include <vector>

namespace desktop {
// One signed QP adjustment per NVENC coding block. Negative deltas preserve detail.
// VBR may spend extra bytes on these blocks, so keep the override local and bounded.
class QualityMap {
    static constexpr int strong = 6, normal = 4, light = 2;
    static constexpr size_t small_area_divisor = 32;
    // Cover resampling and NV12 chroma filtering at the edge of the changed area.
    static constexpr int margin = 2;
    Extent output;
    int block, columns;
    std::vector<int8_t> values;
    int strength = strong;
    bool small_only = false;

    int begin(int pixel, int source, int target) const {
        const auto scaled = static_cast<int>(int64_t(pixel) * target / source);
        return std::max(0, scaled - margin) / block;
    }
    int end(int pixel, int source, int target) const {
        const auto scaled = static_cast<int>((int64_t(pixel) * target + source - 1) / source);
        return (std::min(target, scaled + margin) + block - 1) / block;
    }
    DamageRect blocks(DamageRect rect, Extent source) const {
        return {begin(rect.left, source.width, output.width), begin(rect.top, source.height, output.height),
            end(rect.right, source.width, output.width), end(rect.bottom, source.height, output.height)};
    }

    // Account for the union after alignment. Windows can coalesce or repeat
    // rectangles, and one block must never receive two adjustments.
    size_t mark(DamageRect area) {
        size_t added = 0;
        for (int y = area.top; y < area.bottom; ++y) {
            for (int x = area.left; x < area.right; ++x) {
                auto& value = values[static_cast<size_t>(y) * columns + x];
                if (!value) ++added;
                value = -1;
            }
        }
        return added;
    }

public:
    QualityMap(Extent size, int block_size) : output(size), block(block_size),
        columns((size.width + block - 1) / block),
        values(static_cast<size_t>(columns) * ((size.height + block - 1) / block)) {}

    // Bits per output pixel per frame, including changes applied on a live session.
    // Strong overrides can starve a narrow link. At high rates the unweighted
    // picture is already detailed, so leave the unused headroom to the pacer.
    void rate(int bitrate, int fps) {
        const auto pixels = int64_t(output.width) * output.height * fps;
        const auto milli_bpp = int64_t(bitrate) * 1000 / pixels;
        // With very few bits per pixel, boosting larger HEVC regions
        // can starve the rest of the screen during sustained redraws.
        small_only = milli_bpp < 10 && block == 32;
        if (milli_bpp < 4 || milli_bpp >= 80) strength = 0;
        else if (milli_bpp < 10 || milli_bpp >= 50) strength = light;
        else strength = strong;
    }

    bool enabled() const { return strength != 0; }

    std::span<int8_t> build(const DamageRegions& damage) {
        if (!strength || damage.empty() || damage.full()) return {};
        std::fill(values.begin(), values.end(), int8_t{0});
        const size_t small_limit = values.size() / small_area_divisor;
        const size_t limit = small_only ? small_limit : DamageRegions::coverage_limit(values.size());
        size_t changed = 0;
        for (const auto& rect : damage.rectangles()) {
            const auto area = blocks(rect, damage.source());
            if (static_cast<size_t>(area.right - area.left) * (area.bottom - area.top) > limit) return {};
            changed += mark(area);
            if (changed > limit) return {};
        }
        if (!changed) return {};
        const int area_limit = changed <= small_limit ? strong : changed * 8 <= values.size() ? normal : light;
        const auto delta = static_cast<int8_t>(-std::min(strength, area_limit));
        for (auto& value : values) if (value) value = delta;
        return values;
    }
};
}
