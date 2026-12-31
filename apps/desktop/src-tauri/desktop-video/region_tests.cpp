#include "duplication_damage.hpp"
#include "quality_map.hpp"
#include <stdexcept>
#include <vector>

namespace {
using namespace desktop;
using namespace std::chrono_literals;
constexpr Extent screen{1920, 1080};
constexpr Clock::time_point start{};

void require(bool result) { if (!result) throw std::runtime_error("regional quality regression"); }

void coordinates(DamageRect rect, DamageRect expected) {
    require(rect.left == expected.left && rect.top == expected.top);
    require(rect.right == expected.right && rect.bottom == expected.bottom);
}

void retains_only_pending_rectangles() {
    DamageGate gate(60);
    require(!gate.tracking() && gate.due(start));
    gate.submitted(start, true);
    gate.observe({5, 7, 15, 18}, screen);
    gate.observe(false);
    gate.observe({110, 8, 150, 29}, screen);
    require(!gate.due(start + 10ms) && gate.due(start + 17ms));
    auto areas = gate.regions().rectangles();
    require(areas.size() == 2);
    coordinates(areas[0], {5, 7, 15, 18});
    coordinates(areas[1], {110, 8, 150, 29});
    gate.submitted(start + 17ms, true);
    require(gate.regions().empty() && gate.due(start + 2017ms));
    gate.observe({10, 20, 31, 42}, screen);
    gate.observe(true);
    gate.observe({55, 56, 60, 62}, screen);
    require(gate.regions().full() && gate.due(start + 35ms));
    gate.submitted(start + 35ms, true);
    gate.refresh(30);
    gate.submitted(start + 68ms, false);
    require(!gate.tracking());
    gate.refresh(60);
    require(gate.regions().full());
    gate.submitted(start + 101ms, true);
    require(gate.tracking() && gate.regions().empty());
}

void handles_invalid_and_fragmented_updates() {
    DamageRegions changes;
    changes.add(DamageRect::from_xywh(-9, -7, 17, 20), screen);
    require(changes.rectangles().size() == 1);
    coordinates(changes.rectangles()[0], {0, 0, 8, 13});
    changes.add({1, 2, 50, 50}, {640, 480});
    require(changes.full());
    changes.clear();
    changes.add({9, 7, 8, 13}, screen);
    require(changes.full());
    changes.clear();
    changes.add(DamageRect::from_xywh(1, 1, std::numeric_limits<int>::max(), 3), screen);
    require(changes.full());
    changes.clear();
    changes.add(DamageRect::from_xywh(0, 0, 1, 0), screen);
    require(changes.full());
    changes.clear();
    for (int i = 0; i < static_cast<int>(DamageRegions::capacity); ++i)
        changes.add({i, i, i + 1, i + 1}, screen);
    require(!changes.full());
    changes.add({2, 3, 12, 13}, screen);
    require(changes.full() && !changes.empty() && changes.rectangles().empty());
}

void covers_scaled_blocks_without_duplicates() {
    const Extent output{1280, 720};
    DamageRegions damage;
    for (int i = 0; i < 20; ++i) {
        damage.add({240, 240, 252, 252}, screen);
        damage.add({1, 1, 5, 5}, screen);
    }
    QualityMap avc(output, 16), hevc(output, 32);
    // (160, 160) lies on a block edge. Filtering also affects its upper-left neighbours.
    const auto values = avc.build(damage);
    require(values.size() == 80 * 45);
    require(std::count_if(values.begin(), values.end(), [](int8_t value) { return value < 0; }) == 5);
    require(values[0] < 0 && values[9 * 80 + 9] < 0 && values[10 * 80 + 10] < 0);
    damage.clear();
    damage.add({1919, 1079, 1920, 1080}, screen);
    const auto bottom = hevc.build(damage);
    require(bottom.size() == 40 * 23 && bottom.back() < 0);
    const auto avc_bottom = avc.build(damage);
    require(!avc_bottom.empty() && avc_bottom.front() == 0 && avc_bottom.back() < 0);
    damage.clear();
    require(avc.build(damage).empty() && hevc.build(damage).empty());
    damage.invalidate();
    require(avc.build(damage).empty() && hevc.build(damage).empty());
}

void avoids_spending_on_large_updates() {
    QualityMap quality(screen, 16);
    DamageRegions damage;
    damage.add({38, 74, 218, 205}, screen);
    auto narrow = quality.build(damage);
    require(!narrow.empty());
    const auto delta = *std::min_element(narrow.begin(), narrow.end());
    damage.add({400, 400, 1250, 800}, screen);
    auto larger = quality.build(damage);
    require(!larger.empty() && *std::min_element(larger.begin(), larger.end()) > delta);
    damage.add({1000, 0, 1900, 380}, screen);
    require(quality.build(damage).empty());
    damage.clear();
    damage.add({0, 0, 1920, 1030}, screen);
    require(quality.build(damage).empty());
}

void detects_sparse_gdi_edits_in_partial_tiles() {
    const Extent size{54, 38};
    std::vector<uint8_t> before(size.width * size.height * 4), after = before;
    after[1] = 1;
    after.back() = 1;
    DamageGate gate(60);
    gate.submitted(start, true);
    require(BgraChanges(before, after, size).observe(gate));
    auto areas = gate.regions().rectangles();
    require(areas.size() == 2);
    coordinates(areas.front(), {0, 0, 16, 16});
    coordinates(areas.back(), {48, 32, 54, 38});
    gate.submitted(start + 17ms, true);
    require(!BgraChanges(after, after, size).observe(gate));
    require(gate.regions().empty() && !gate.due(start + 33ms));
    DamageGate disabled(60);
    disabled.submitted(start);
    require(BgraChanges(before, after, size).observe(disabled));
    require(disabled.regions().full() && disabled.due(start + 17ms));
}

struct Metadata {
    bool error = false;
    HRESULT GetFrameDirtyRects(UINT, RECT* dirty, UINT* length) const {
        *length = sizeof(RECT);
        dirty[0] = {10, 20, 50, 60};
        return error ? DXGI_ERROR_MORE_DATA : S_OK;
    }
    HRESULT GetFrameMoveRects(UINT, DXGI_OUTDUPL_MOVE_RECT* moves, UINT* length) const {
        *length = sizeof(DXGI_OUTDUPL_MOVE_RECT);
        moves[0] = {{20, 40}, {100, 120, 150, 170}};
        return S_OK;
    }
};

void maps_rotated_duplicated_surfaces_and_moves() {
    const UINT bytes = sizeof(RECT) + sizeof(DXGI_OUTDUPL_MOVE_RECT);
    DamageGate gate(60);
    Metadata metadata;
    gate.submitted(start, true);
    observe_duplication(metadata, gate, {screen, DXGI_MODE_ROTATION_ROTATE90}, bytes);
    const auto areas = gate.regions().rectangles();
    require(areas.size() == 3 && gate.regions().source() == Extent{1080, 1920});
    coordinates(areas[0], {1020, 10, 1060, 50});
    coordinates(areas[1], {910, 100, 960, 150});
    coordinates(areas[2], {990, 20, 1040, 70});
    gate.submitted(start + 17ms, true);
    observe_duplication(metadata, gate, {screen, DXGI_MODE_ROTATION_ROTATE180}, bytes);
    require(gate.regions().rectangles().size() == 3 && gate.regions().source() == screen);
    coordinates(gate.regions().rectangles()[0], {1870, 1020, 1910, 1060});
    gate.submitted(start + 34ms, true);
    observe_duplication(metadata, gate, {screen, DXGI_MODE_ROTATION_ROTATE270}, bytes);
    require(gate.regions().rectangles().size() == 3);
    coordinates(gate.regions().rectangles()[0], {20, 1870, 60, 1910});
}

void metadata_failures_keep_frames() {
    for (UINT length : {0u, 1u, 40u, 4096u}) {
        Metadata metadata{length == 40};
        DamageGate gate(60);
        gate.submitted(start, true);
        observe_duplication(metadata, gate, {screen, DXGI_MODE_ROTATION_IDENTITY}, length);
        require(gate.regions().full() && gate.due(start + 17ms));
    }
}

void check_delta(QualityMap& map, const DamageRegions& damage, int expected) {
    const auto values = map.build(damage);
    require(!values.empty() && values.front() == expected);
}

void limits_quality_overrides_after_rate_changes() {
    QualityMap map({2560, 1440}, 16);
    DamageRegions area;
    area.add({5, 5, 80, 80}, {2560, 1440});
    map.rate(1'800'000, 30);
    check_delta(map, area, -6);
    map.rate(600'000, 30);
    check_delta(map, area, -2);
    map.rate(200'000, 30);
    require(map.build(area).empty());
    map.rate(12'000'000, 30);
    require(map.build(area).empty());
    map.rate(12'000'000, 60);
    check_delta(map, area, -2);
    QualityMap hevc({2560, 1440}, 32);
    hevc.rate(600'000, 30);
    check_delta(hevc, area, -2);
    area.add({1728, 928, 2528, 1152}, {2560, 1440});
    require(hevc.build(area).empty());
    map.rate(600'000, 30);
    check_delta(map, area, -2);
    hevc.rate(1'800'000, 30);
    check_delta(hevc, area, -4);
    hevc.rate(6'000'000, 30);
    check_delta(hevc, area, -2);
}
}

int main() {
    retains_only_pending_rectangles();
    handles_invalid_and_fragmented_updates();
    covers_scaled_blocks_without_duplicates();
    avoids_spending_on_large_updates();
    detects_sparse_gdi_edits_in_partial_tiles();
    maps_rotated_duplicated_surfaces_and_moves();
    metadata_failures_keep_frames();
    limits_quality_overrides_after_rate_changes();
}
