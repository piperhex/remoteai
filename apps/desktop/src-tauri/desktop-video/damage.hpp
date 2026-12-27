#pragma once
#include "regions.hpp"
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <span>

namespace desktop {
using Clock = std::chrono::steady_clock;
// A periodic full refresh bounds recovery after packet loss, even on an idle desktop.
constexpr auto refresh_interval = std::chrono::seconds(2);

class DamageGate {
    Clock::duration interval;
    Clock::time_point sent{};
    Clock::time_point next{};
    DamageRegions pending;
    bool track = false;
    bool started = false;
public:
    explicit DamageGate(int fps) : interval(std::chrono::nanoseconds(1'000'000'000 / fps)) {}
    void refresh(int fps) {
        interval = std::chrono::nanoseconds(1'000'000'000 / fps);
        pending.invalidate();
    }
    void observe(bool changed) { if (changed) pending.invalidate(); }
    void observe(DamageRect rect, Extent size) {
        if (tracking()) pending.add(rect, size);
        else observe(true);
    }
    bool tracking() const { return track && !pending.full(); }
    const DamageRegions& regions() const { return pending; }
    bool due(Clock::time_point now) const {
        return !started || now - sent >= refresh_interval || (!pending.empty() && now >= next);
    }
    // Timed GDI polling and frame submission must agree on the next slot.
    // A separate timer origin can wake just before the gate, losing updates at 60 Hz.
    Clock::time_point next_slot(Clock::time_point now) const {
        // Keep the original cadence: resetting from each arrival quantizes 144 Hz -> 60 FPS to 48 FPS.
        // Advance past missed slots without emitting a burst after an idle screen or slow encoder.
        if (!started) return now + interval;
        if (now < next) return next;
        return next + interval * ((now - next) / interval + 1);
    }
    void submitted(Clock::time_point now, bool track_regions = false) {
        next = next_slot(now);
        sent = now; started = true; pending.clear();
        // A change of rate or a driver fallback during submission can change the next frame's needs.
        track = track_regions;
    }
};

// GDI has no change metadata. Skip identical bands with one comparison and
// refine only changed bands. Never discard single-channel, one-level edits.
class BgraChanges {
    static constexpr int tile = 16;
    std::span<const uint8_t> previous, current;
    Extent size;
    size_t stride;

    bool changed(DamageRect rect) const {
        for (int row = rect.top; row < rect.bottom; ++row) {
            const auto at = row * stride + rect.left * 4;
            if (std::memcmp(previous.data() + at, current.data() + at, (rect.right - rect.left) * 4)) return true;
        }
        return false;
    }

    void band(DamageGate& gate, int y, int bottom) const {
        int start = -1;
        for (int x = 0; x < size.width; x += tile) {
            if (changed({x, y, std::min(x + tile, size.width), bottom})) {
                if (start < 0) start = x;
            } else if (start >= 0) {
                gate.observe({start, y, x, bottom}, size);
                if (!gate.tracking()) return;
                start = -1;
            }
        }
        if (start >= 0) gate.observe({start, y, size.width, bottom}, size);
    }
public:
    BgraChanges(std::span<const uint8_t> before, std::span<const uint8_t> after, Extent extent)
        : previous(before), current(after), size(extent), stride(static_cast<size_t>(size.width) * 4) {}

    // Only copy a new reference when the pixels actually changed.
    bool observe(DamageGate& gate) const {
        if (previous.size() != current.size() || current.size() != stride * size.height) {
            gate.observe(true);
            return true;
        }
        bool edited = false;
        for (int y = 0; y < size.height; y += tile) {
            const int bottom = std::min(y + tile, size.height);
            if (!std::memcmp(previous.data() + y * stride, current.data() + y * stride, (bottom - y) * stride))
                continue;
            edited = true;
            if (gate.tracking()) band(gate, y, bottom);
            else gate.observe(true);
            if (!gate.tracking()) break;
        }
        return edited;
    }
};
}
