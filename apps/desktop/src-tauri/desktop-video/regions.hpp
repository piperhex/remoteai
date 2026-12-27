#pragma once
#include <algorithm>
#include <array>
#include <cstddef>
#include <limits>
#include <span>

namespace desktop {
struct Extent {
    int width, height;
    bool operator==(const Extent&) const = default;
};

struct DamageRect {
    int left = 0, top = 0, right = 0, bottom = 0;
    bool empty() const { return left >= right || top >= bottom; }
    static DamageRect from_xywh(int x, int y, int width, int height) {
        constexpr auto max_coord = std::numeric_limits<int>::max();
        // Malformed WGC metadata still represents an update. An empty rectangle
        // invalidates the hint while preserving the frame for ordinary encoding.
        if (width <= 0 || height <= 0 || x > max_coord - width || y > max_coord - height) return {};
        return {x, y, x + width, y + height};
    }
};

// Half-open coordinates in the upright source, before the video processor scales it.
// Losing metadata must only disable the quality hint, never suppress a real frame.
class DamageRegions {
public:
    static constexpr size_t capacity = 128;
    static constexpr size_t coverage_limit(size_t pixels) { return pixels / 4; }
    bool full() const { return whole; }
    bool empty() const { return !whole && count == 0; }
    Extent source() const { return size; }
    std::span<const DamageRect> rectangles() const { return {entries.data(), count}; }
    void clear() { count = 0; whole = false; }
    void invalidate() { count = 0; whole = true; }

    void add(DamageRect rect, Extent extent) {
        if (whole) return;
        if (count && extent != size) return invalidate();
        size = extent;
        rect.left = std::max(0, rect.left);
        rect.top = std::max(0, rect.top);
        rect.right = std::min(size.width, rect.right);
        rect.bottom = std::min(size.height, rect.bottom);
        if (rect.empty()) return invalidate();
        if (!count || !combine(entries[count - 1], rect)) {
            if (count == capacity) return invalidate();
            entries[count++] = rect;
        }
        // Stop refining a large animation early, before the output block coverage check.
        const auto& last = entries[count - 1];
        if (static_cast<size_t>(last.right - last.left) * (last.bottom - last.top)
            > coverage_limit(static_cast<size_t>(size.width) * size.height)) invalidate();
    }

private:
    static bool combine(DamageRect& a, const DamageRect& b) {
        if (a.left != b.left || a.right != b.right || a.top > b.bottom || a.bottom < b.top) return false;
        a.top = std::min(a.top, b.top);
        a.bottom = std::max(a.bottom, b.bottom);
        return true;
    }
    std::array<DamageRect, capacity> entries{};
    Extent size{};
    size_t count = 0;
    bool whole = false;
};
}
