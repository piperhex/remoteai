#pragma once
#include "damage.hpp"
#include <dxgi1_2.h>

namespace desktop {
struct DuplicationSurface {
    Extent size;
    DXGI_MODE_ROTATION rotation;

    // Desktop Duplication reports coordinates on the unrotated texture. Apply
    // the same clockwise rotation as the D3D11 video processor before scaling.
    void add(DamageGate& gate, RECT rect) const {
        const auto [w, h] = size;
        if (rect.left < 0 || rect.top < 0 || rect.right > w || rect.bottom > h
            || rect.left >= rect.right || rect.top >= rect.bottom) return gate.observe(true);
        switch (rotation) {
        case DXGI_MODE_ROTATION_ROTATE90:
            return gate.observe({h - rect.bottom, rect.left, h - rect.top, rect.right}, {h, w});
        case DXGI_MODE_ROTATION_ROTATE180:
            return gate.observe({w - rect.right, h - rect.bottom, w - rect.left, h - rect.top}, size);
        case DXGI_MODE_ROTATION_ROTATE270:
            return gate.observe({rect.top, w - rect.right, rect.bottom, w - rect.left}, {h, w});
        default:
            return gate.observe({rect.left, rect.top, rect.right, rect.bottom}, size);
        }
    }

    void move(DamageGate& gate, const DXGI_OUTDUPL_MOVE_RECT& entry) const {
        const auto& dst = entry.DestinationRect;
        add(gate, dst);
        if (!gate.tracking()) return;
        const auto [x, y] = entry.SourcePoint;
        const auto width = dst.right - dst.left, height = dst.bottom - dst.top;
        if (x < 0 || x > size.width - width || y < 0 || y > size.height - height) return gate.observe(true);
        // Include the exposed source even if it wasn't returned separately as dirty.
        add(gate, {x, y, x + width, y + height});
    }
};

// Regions only guide compression. Always keep the authoritative complete texture
// and fall back to ordinary encoding when Windows cannot describe the update.
template<class Duplication>
void observe_duplication(Duplication& duplication, DamageGate& gate, DuplicationSurface surface, UINT metadata) {
    std::array<RECT, DamageRegions::capacity> dirty;
    std::array<DXGI_OUTDUPL_MOVE_RECT, DamageRegions::capacity / 2> moves;
    if (!gate.tracking() || !metadata || metadata > sizeof(dirty)) return gate.observe(true);
    UINT dirty_bytes = 0, move_bytes = 0;
    if (FAILED(duplication.GetFrameDirtyRects(sizeof(dirty), dirty.data(), &dirty_bytes))
        || FAILED(duplication.GetFrameMoveRects(sizeof(moves), moves.data(), &move_bytes))
        || dirty_bytes > sizeof(dirty) || dirty_bytes % sizeof(RECT)
        || move_bytes > sizeof(moves) || move_bytes % sizeof(DXGI_OUTDUPL_MOVE_RECT)
        || !(dirty_bytes + move_bytes) || dirty_bytes + move_bytes > metadata) return gate.observe(true);
    for (size_t i = 0; i < dirty_bytes / sizeof(RECT) && gate.tracking(); ++i) surface.add(gate, dirty[i]);
    for (size_t i = 0; i < move_bytes / sizeof(DXGI_OUTDUPL_MOVE_RECT) && gate.tracking(); ++i)
        surface.move(gate, moves[i]);
}
}
