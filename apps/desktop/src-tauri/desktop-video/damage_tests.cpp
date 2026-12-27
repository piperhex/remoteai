#include "damage.hpp"
#include <stdexcept>
#include <vector>

using namespace desktop;
void require(bool condition) { if (!condition) throw std::runtime_error("damage regression"); }

void retains_changes_while_throttled() {
    const Clock::time_point start{};
    DamageGate gate(60);
    require(gate.due(start));
    gate.submitted(start);
    gate.observe(true);
    gate.observe(false);
    require(!gate.due(start + std::chrono::milliseconds(5)));
    require(gate.due(start + std::chrono::milliseconds(17)));
    gate.submitted(start + std::chrono::milliseconds(17));
    require(!gate.due(start + std::chrono::seconds(1)));
    require(gate.due(start + std::chrono::seconds(3)));
}

void preserves_tiny_changes_and_erasure() {
    std::vector<uint8_t> first(64 * 64 * 4), next = first;
    DamageGate gate(60);
    gate.submitted({}, true);
    require(!BgraChanges(first, next, {64, 64}).observe(gate));
    require(gate.regions().empty());
    next[(23 * 64 + 17) * 4] = 1;
    require(BgraChanges(first, next, {64, 64}).observe(gate));
    const auto areas = gate.regions().rectangles();
    require(areas.size() == 1 && areas[0].top == 16 && areas[0].bottom == 32);
    require(areas[0].left == 16 && areas[0].right == 32);
    gate.submitted({}, true);
    require(BgraChanges(next, first, {64, 64}).observe(gate));
    require(!gate.regions().empty());
    require(BgraChanges({}, first, {64, 64}).observe(gate));
    require(gate.regions().full());
}

void preserves_requested_average_with_a_faster_source() {
    for (const int source_fps : {120, 144, 165}) {
        DamageGate gate(60);
        int frames = 0;
        for (int tick = 0; tick < source_fps * 10; ++tick) {
            const auto now = Clock::time_point{} + std::chrono::nanoseconds(1'000'000'000LL * tick / source_fps);
            gate.observe(true);
            if (!gate.due(now)) continue;
            gate.submitted(now);
            ++frames;
        }
        require(frames >= 599 && frames <= 601);
    }
}

void skips_missed_slots_without_bursts_or_duplicate_updates() {
    DamageGate gate(60);
    const Clock::time_point start{};
    gate.submitted(start);
    gate.observe(true);
    const auto delayed = start + std::chrono::milliseconds(450);
    require(gate.due(delayed));
    gate.submitted(delayed);
    require(!gate.due(delayed));
    gate.observe(true);
    require(!gate.due(delayed));
    require(gate.due(delayed + std::chrono::milliseconds(17)));
}

void paces_gdi_from_the_submission_deadline() {
    using namespace std::chrono_literals;
    constexpr Clock::time_point start{};
    constexpr auto period = std::chrono::nanoseconds(1'000'000'000 / 60);
    DamageGate gate(60);
    // The first blit may take longer than subsequent polls.
    auto captured = start + 4ms;
    gate.submitted(captured);
    for (int frame = 1; frame <= 120; ++frame) {
        const auto poll = gate.next_slot(captured + 1ms);
        require(poll == start + 4ms + period * frame);
        captured = poll + (frame % 2 ? 1ms : 2ms);
        gate.observe(true);
        require(gate.due(captured));
        gate.submitted(captured);
    }
    const auto idle = captured + 200ms;
    require(!gate.due(idle) && gate.next_slot(idle) > idle);
    const auto resumed = gate.next_slot(idle);
    gate.refresh(15);
    require(gate.due(resumed));
    gate.submitted(resumed);
    require(gate.next_slot(resumed + 1ms) > resumed + 66ms);
}

int main() {
    retains_changes_while_throttled();
    preserves_tiny_changes_and_erasure();
    preserves_requested_average_with_a_faster_source();
    skips_missed_slots_without_bursts_or_duplicate_updates();
    paces_gdi_from_the_submission_deadline();
}
