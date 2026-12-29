#include "platform.hpp"
#include "windows_extension_settings.hpp"
#include "windows_topology.hpp"
#include <chrono>
#include <thread>

namespace {
using namespace remote_display;
using namespace std::chrono_literals;

const DISPLAYCONFIG_SOURCE_MODE& source(const Topology& desktop, const DISPLAYCONFIG_PATH_INFO& path) {
    return desktop.modes.at(path.sourceInfo.modeInfoIdx).sourceMode;
}

bool preserves(const Topology& before, const Topology& after) {
    return std::all_of(before.paths.begin(), before.paths.end(), [&](const auto& old) {
        const auto current = std::find_if(after.paths.begin(), after.paths.end(),
            [&](const auto& path) { return same_target(old, path); });
        if (current == after.paths.end()) return false;
        const auto& a = source(before, old);
        const auto& b = source(after, *current);
        return a.position.x == b.position.x && a.position.y == b.position.y
            && a.width == b.width && a.height == b.height;
    });
}

POINTL right_of(const Topology& original) {
    POINTL anchor{};
    for (const auto& path : original.paths) {
        const auto& mode = source(original, path);
        const auto edge = mode.position.x + static_cast<LONG>(mode.width);
        if (edge > anchor.x) anchor = {edge, mode.position.y};
    }
    return anchor;
}

bool matches(const DEVMODEW& current, ExtensionMode wanted) {
    return current.dmPelsWidth == wanted.width && current.dmPelsHeight == wanted.height
        && current.dmDisplayFrequency == wanted.fps && current.dmBitsPerPel == 32;
}

void select_mode(const std::wstring& device, ExtensionMode wanted, POINTL position) {
    InputDesktopScope desktop;
    DEVMODEW mode{};
    mode.dmSize = sizeof(mode);
    for (DWORD index = 0; EnumDisplaySettingsW(device.c_str(), index, &mode); ++index) {
        if (!matches(mode, wanted)) continue;
        mode.dmPosition = position;
        mode.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | DM_BITSPERPEL | DM_POSITION;
        if (ChangeDisplaySettingsExW(device.c_str(), &mode, nullptr, 0, nullptr) != DISP_CHANGE_SUCCESSFUL)
            throw std::runtime_error("extension mode change failed");
        return;
    }
    throw std::runtime_error("extension resolution or refresh unavailable");
}

DISPLAYCONFIG_PATH_INFO discover(const Topology& original) {
    for (int attempt = 0; attempt < 100; ++attempt) {
        const auto all = topology(QDC_ALL_PATHS);
        const auto found = std::find_if(all.paths.begin(), all.paths.end(), [](const auto& path) {
            return path.targetInfo.targetAvailable && owned_adapter(path);
        });
        if (found == all.paths.end()) { std::this_thread::sleep_for(100ms); continue; }
        auto path = *found;
        if (!(path.flags & DISPLAYCONFIG_PATH_ACTIVE) || !preserves(original, topology())) {
            auto extended = original;
            path.flags |= DISPLAYCONFIG_PATH_ACTIVE;
            path.sourceInfo.modeInfoIdx = path.targetInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID;
            extended.paths.push_back(path);
            apply(extended);
        }
        return path;
    }
    throw std::runtime_error("extension display did not arrive");
}

// One independent output. Never use the privacy commit, lock-on-loss, hidden startup,
// borrowed virtual monitor or power-off recovery behaviour for a tablet.
class WindowsExtension final : public PrivacyPlatform {
    ExtensionMode mode;
    HANDLE exclusive = nullptr;
    ExtensionSettings settings;
    DISPLAYCONFIG_PATH_INFO target{};
    std::wstring selected;
    Topology original;
    bool enabled = false, ready = false;

    void release() {
        if (!exclusive) return;
        ReleaseMutex(exclusive);
        CloseHandle(exclusive);
        exclusive = nullptr;
    }

    void detach() {
        auto active = topology();
        // During startup Windows can recall a former single-display layout. Roll that
        // transaction back only on failed startup, never overwrite later user edits.
        if (!ready && !preserves(original, active)) {
            try { apply(original); } catch (const std::exception&) {}
            active = topology();
        }
        const auto count = std::erase_if(active.paths, owned_adapter);
        if (count && active.paths.empty()) throw std::runtime_error("waiting for another display");
        if (count) apply(active);
        if (!ExtensionSettings::disabled()) set_privacy_device_enabled(false);
        enabled = false;
    }
public:
    explicit WindowsExtension(ExtensionMode requested) : mode(requested) {}
    ~WindowsExtension() override { release(); }

    std::string prepare() override {
        exclusive = acquire_display();
        original = topology();
        if (original.paths.empty() || std::any_of(original.paths.begin(), original.paths.end(), owned_adapter))
            throw std::runtime_error("extension requires a separate desktop");
        settings.prepare(mode);
        enabled = true;
        set_privacy_device_enabled(true);
        target = discover(original);
        selected = source_name(target);
        select_mode(selected, mode, right_of(original));
        verify();
        if (!preserves(original, topology())) throw std::runtime_error("original display layout changed");
        ready = true;
        return display_id(selected);
    }
    void commit() override { verify(); }
    bool rotate() override {
        verify();
        const auto active = topology();
        auto current = std::find_if(active.paths.begin(), active.paths.end(),
            [&](const auto& path) { return same_target(target, path) && owned_adapter(path); });
        if (current == active.paths.end() || source_name(*current) != selected) return false;
        std::swap(mode.width, mode.height);
        select_mode(selected, mode, source(active, *current).position);
        verify();
        return true;
    }
    void verify() override {
        const auto active = topology();
        auto current = std::find_if(active.paths.begin(), active.paths.end(),
            [&](const auto& path) { return same_target(target, path) && owned_adapter(path); });
        if (current == active.paths.end() || source_name(*current) != selected)
            throw std::runtime_error("extension display disconnected");
        const auto& tablet = source(active, *current);
        for (const auto& path : active.paths) {
            if (same_target(path, *current)) continue;
            const auto& other = source(active, path);
            if (tablet.position.x == other.position.x && tablet.position.y == other.position.y)
                throw std::runtime_error("extension display was duplicated");
        }
        InputDesktopScope desktop;
        DEVMODEW current_mode{};
        current_mode.dmSize = sizeof(current_mode);
        if (!EnumDisplaySettingsW(selected.c_str(), ENUM_CURRENT_SETTINGS, &current_mode)
            || !matches(current_mode, mode)) throw std::runtime_error("extension output mode changed");
    }
    void restore(bool) override {
        if (enabled) detach();
        settings.restore();
        release();
    }
};
}
std::unique_ptr<PrivacyPlatform> extension_platform(ExtensionMode mode) {
    return std::make_unique<WindowsExtension>(mode);
}
