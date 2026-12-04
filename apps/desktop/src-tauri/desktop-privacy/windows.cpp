#include "platform.hpp"
#include "recovery.hpp"
#include "windows_driver.hpp"
#include "windows_desktop.hpp"
#include "windows_restore.hpp"
#include "windows_power.hpp"
#include <wtsapi32.h>
#include <algorithm>
#include <cwctype>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
constexpr DWORD fallback_width = 1920;
constexpr DWORD fallback_height = 1080;
constexpr DWORD privacy_refresh_rate = 60;
constexpr DWORD privacy_color_depth = 32;
struct Topology {
    std::vector<DISPLAYCONFIG_PATH_INFO> paths;
    std::vector<DISPLAYCONFIG_MODE_INFO> modes;
};
Topology topology(UINT32 flags = QDC_ONLY_ACTIVE_PATHS) {
    InputDesktopScope desktop;
    for (int attempt = 0; attempt < 5; ++attempt) {
        UINT32 paths = 0, modes = 0;
        if (GetDisplayConfigBufferSizes(flags, &paths, &modes)) throw std::runtime_error("display query failed");
        Topology value{std::vector<DISPLAYCONFIG_PATH_INFO>(paths), std::vector<DISPLAYCONFIG_MODE_INFO>(modes)};
        const auto result = QueryDisplayConfig(flags, &paths, value.paths.data(), &modes, value.modes.data(), nullptr);
        if (result == ERROR_INSUFFICIENT_BUFFER) continue;
        if (result) throw std::runtime_error("display topology unavailable");
        value.paths.resize(paths); value.modes.resize(modes); return value;
    }
    throw std::runtime_error("display topology changed");
}
std::wstring source_name(const DISPLAYCONFIG_PATH_INFO& path) {
    InputDesktopScope desktop;
    DISPLAYCONFIG_SOURCE_DEVICE_NAME name{};
    name.header = {DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, sizeof(name), path.sourceInfo.adapterId, path.sourceInfo.id};
    if (DisplayConfigGetDeviceInfo(&name.header)) throw std::runtime_error("display identity unavailable");
    return name.viewGdiDeviceName;
}
bool matches_adapter(const DISPLAYCONFIG_PATH_INFO& path, std::wstring instance) {
    if (instance.empty()) return false;
    InputDesktopScope desktop;
    DISPLAYCONFIG_ADAPTER_NAME name{};
    name.header = {DISPLAYCONFIG_DEVICE_INFO_GET_ADAPTER_NAME, sizeof(name), path.targetInfo.adapterId, 0};
    if (DisplayConfigGetDeviceInfo(&name.header)) throw std::runtime_error("display adapter identity unavailable");
    std::replace(instance.begin(), instance.end(), L'\\', L'#');
    auto device = std::wstring(name.adapterDevicePath);
    std::transform(instance.begin(), instance.end(), instance.begin(), towlower);
    std::transform(device.begin(), device.end(), device.begin(), towlower);
    return !instance.empty() && device.find(instance + L'#') != std::wstring::npos;
}
bool owned_adapter(const DISPLAYCONFIG_PATH_INFO& path) {
    return matches_adapter(path, privacy_device_instance());
}
std::string display_id(const std::wstring& selected) {
    std::string name;
    for (const auto ch : selected) {
        if (ch > 127) throw std::runtime_error("invalid display identifier");
        name.push_back(static_cast<char>(ch));
    }
    return name;
}
void apply(Topology& value) {
    InputDesktopScope desktop;
    const auto result = SetDisplayConfig(static_cast<UINT32>(value.paths.size()), value.paths.data(),
        static_cast<UINT32>(value.modes.size()), value.modes.data(),
        SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES);
    if (result) throw std::runtime_error("display configuration failed: " + std::to_string(result));
}
void restore_layout(Topology& value) {
    apply(value);
    retain_screen_power();
}
void verify_restored_display() {
    const auto active = topology();
    if (std::none_of(active.paths.begin(), active.paths.end(), [](const auto& path) {
        return !owned_adapter(path);
    }))
        throw std::runtime_error("waiting for an ordinary display before releasing privacy display");
}
bool ordinary_display_available() {
    const auto available = topology(QDC_ALL_PATHS);
    return std::any_of(available.paths.begin(), available.paths.end(), [](const auto& path) {
        return path.targetInfo.targetAvailable && !owned_adapter(path);
    });
}
void restore_saved_configuration() {
    InputDesktopScope desktop;
    const auto result = SetDisplayConfig(0, nullptr, 0, nullptr, SDC_APPLY | SDC_USE_DATABASE_CURRENT);
    if (result) throw std::runtime_error("saved display restoration failed: " + std::to_string(result));
    retain_screen_power();
}
DisplayRestoration restore_topology(Topology& original) {
    return restore_display_configuration(ordinary_display_available, [&](DisplayConfiguration configuration) {
        if (configuration == DisplayConfiguration::Original) restore_layout(original);
        else restore_saved_configuration();
    }, verify_restored_display);
}
bool session_locked() {
    DWORD session = 0, bytes = 0;
    if (!ProcessIdToSessionId(GetCurrentProcessId(), &session)) return false;
    LPWSTR buffer = nullptr;
    if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, session, WTSSessionInfoEx, &buffer, &bytes)) return false;
    const auto info = reinterpret_cast<WTSINFOEXW*>(buffer);
    const bool locked = bytes >= sizeof(WTSINFOEXW) && info->Level == 1
        && info->Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK;
    WTSFreeMemory(buffer); return locked;
}
void lock_session() {
    if (session_locked()) return;
    if (!LockWorkStation()) throw std::runtime_error("lock request failed");
    for (int i = 0; i < 100; ++i) {
        if (session_locked()) return;
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    throw std::runtime_error("lock not confirmed");
}
void size_private_display(const std::wstring& selected, const Topology& original) {
    InputDesktopScope desktop;
    DWORD width = fallback_width, height = fallback_height;
    for (const auto& mode : original.modes) {
        if (mode.infoType != DISPLAYCONFIG_MODE_INFO_TYPE_SOURCE) continue;
        if (mode.sourceMode.position.x || mode.sourceMode.position.y) continue;
        width = mode.sourceMode.width; height = mode.sourceMode.height; break;
    }
    DEVMODEW chosen{}; chosen.dmSize = sizeof(chosen);
    DEVMODEW mode{}; mode.dmSize = sizeof(mode);
    for (DWORD index = 0; EnumDisplaySettingsW(selected.c_str(), index, &mode); ++index) {
        if (mode.dmBitsPerPel != privacy_color_depth || mode.dmDisplayFrequency != privacy_refresh_rate) continue;
        if (mode.dmPelsWidth == width && mode.dmPelsHeight == height) { chosen = mode; break; }
        if (mode.dmPelsWidth == fallback_width && mode.dmPelsHeight == fallback_height) chosen = mode;
    }
    if (!chosen.dmPelsWidth) throw std::runtime_error("privacy resolution unavailable");
    chosen.dmFields = DM_PELSWIDTH | DM_PELSHEIGHT | DM_DISPLAYFREQUENCY | DM_BITSPERPEL;
    if (ChangeDisplaySettingsExW(selected.c_str(), &chosen, nullptr, 0, nullptr) != DISP_CHANGE_SUCCESSFUL)
        throw std::runtime_error("privacy resolution change failed");
}
class WindowsPrivacy final : public PrivacyPlatform {
    HANDLE exclusive = nullptr;
    Topology original;
    bool created = false;
    bool private_screen = false;
    bool release_display = false;
    PrivacyRecovery recovery;
    std::wstring selected;
    bool capture_only;
    bool borrowed = false;
    VirtualOutputPower power;

    bool borrow_virtual_output() {
        const auto devices = capture_virtual_devices();
        const auto all = topology(QDC_ALL_PATHS);
        auto usable = [&](const auto& path) {
            return path.targetInfo.targetAvailable && (
                path.targetInfo.outputTechnology == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_VIRTUAL
                || std::any_of(devices.begin(), devices.end(), [&](const auto& id) { return matches_adapter(path, id); }));
        };
        auto found = std::find_if(original.paths.begin(), original.paths.end(), usable);
        if (found != original.paths.end()) {
            borrowed_target = found->targetInfo;
            selected = source_name(*found);
            borrowed = created = true;
            return true;
        }
        auto available = std::find_if(all.paths.begin(), all.paths.end(), usable);
        if (available == all.paths.end()) return false;
        borrowed_target = available->targetInfo;
        borrowed = created = true;
        auto path = *available;
        path.flags |= DISPLAYCONFIG_PATH_ACTIVE;
        path.sourceInfo.modeInfoIdx = path.targetInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID;
        Topology only{{path}, {}};
        apply(only);
        const auto active = topology();
        if (active.paths.size() != 1 || !is_selected_target(active.paths.front()))
            throw std::runtime_error("virtual display activation failed");
        selected = source_name(active.paths.front());
        return true;
    }
    DISPLAYCONFIG_PATH_TARGET_INFO borrowed_target{};
    bool is_selected_target(const DISPLAYCONFIG_PATH_INFO& path) const {
        if (!borrowed) return owned_adapter(path);
        const auto& id = path.targetInfo.adapterId;
        const auto& wanted = borrowed_target.adapterId;
        return id.LowPart == wanted.LowPart && id.HighPart == wanted.HighPart
            && path.targetInfo.id == borrowed_target.id;
    }
    void restore_borrowed() {
        // A pre-existing virtual desktop can remain in place if its mode also stayed the same.
        if (original.paths.size() == 1 && is_selected_target(original.paths.front())) {
            const auto active = topology();
            if (active.paths.size() == 1 && is_selected_target(active.paths.front())) {
                const auto& saved = original.modes.at(original.paths.front().sourceInfo.modeInfoIdx).sourceMode;
                const auto& now = active.modes.at(active.paths.front().sourceInfo.modeInfoIdx).sourceMode;
                if (now.width == saved.width && now.height == saved.height && now.pixelFormat == saved.pixelFormat
                    && now.position.x == saved.position.x && now.position.y == saved.position.y) return;
            }
        }
        try { restore_layout(original); } catch (const std::exception&) { restore_saved_configuration(); }
    }
    std::string discover() {
        for (int attempt = 0; attempt < 100; ++attempt) {
            auto all = topology(QDC_ALL_PATHS);
            auto found = std::find_if(all.paths.begin(), all.paths.end(), [](const auto& path) {
                return path.targetInfo.targetAvailable && owned_adapter(path);
            });
            if (found != all.paths.end()) {
                selected = source_name(*found);
                // Activate just the new path alongside the snapshot, without changing saved Windows defaults.
                if (!(found->flags & DISPLAYCONFIG_PATH_ACTIVE)) {
                    // Remembered privacy switches directly to the virtual output, before capture.
                    const bool hidden = capture_only || start_hidden();
                    auto extended = hidden ? Topology{} : original;
                    auto added = *found;
                    added.flags |= DISPLAYCONFIG_PATH_ACTIVE;
                    added.sourceInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID;
                    added.targetInfo.modeInfoIdx = DISPLAYCONFIG_PATH_MODE_IDX_INVALID;
                    extended.paths.push_back(added);
                    if (hidden) private_screen = true;
                    apply(extended);
                    if (!hidden) retain_screen_power();
                }
                return display_id(selected);
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        throw std::runtime_error("virtual display did not arrive");
    }
public:
    explicit WindowsPrivacy(bool power_capture = false) : capture_only(power_capture) {}
    ~WindowsPrivacy() override { if (exclusive) CloseHandle(exclusive); }
    std::string prepare() override {
        exclusive = CreateMutexW(nullptr, FALSE, L"Global\\RemoteAI.PrivacyDisplay");
        const auto acquired = exclusive ? WaitForSingleObject(exclusive, 2000) : WAIT_FAILED;
        if (acquired != WAIT_OBJECT_0 && acquired != WAIT_ABANDONED) throw std::runtime_error("privacy already active");
        original = topology();
        if (original.paths.empty()) throw std::runtime_error("no original desktop");
        if (capture_only && !screen_off_requested()) throw std::runtime_error("screen power changed");
        if (capture_only && borrow_virtual_output()) {
            commit();
            return display_id(selected);
        }
        // A screen retained for a headless host predates this session and must remain
        // usable after it ends, including after another monitor is connected.
        release_display = std::none_of(original.paths.begin(), original.paths.end(), owned_adapter);
        ensure_privacy_driver();
        created = true;
        set_privacy_device_enabled(true);
        const auto name = discover();
        size_private_display(selected, original);
        if (capture_only || start_hidden()) commit();
        return name;
    }
    void commit() override {
        auto only = topology();
        const auto previous_count = only.paths.size();
        std::erase_if(only.paths, [&](const auto& path) {
            return source_name(path) != selected || !is_selected_target(path);
        });
        if (only.paths.size() != 1) throw std::runtime_error("virtual display missing");
        auto& mode = only.modes.at(only.paths[0].sourceInfo.modeInfoIdx);
        mode.sourceMode.position = {0, 0};
        private_screen = true;
        if (previous_count != 1) apply(only);
        verify();
    }
    void verify() override {
        if (!private_screen) return;
        const auto verified = topology();
        if (verified.paths.size() != 1 || !is_selected_target(verified.paths[0]))
            throw std::runtime_error("physical display still active");
        power.refresh();
    }
    bool follow_screen_power() override {
        // The owner may restore the physical display while ICE is still negotiating or the viewer is stalled.
        if (capture_only && created && !screen_off_requested()) {
            restore(false);
        } else if (private_screen && power.needs_wake()) {
            // A late power-off notification can arrive after switching layouts. Recheck the
            // actual targets on this thread before sending any wake to the console.
            verify();
        }
        return created && (capture_only || power.active());
    }
    void restore(bool lock) override {
        if (!created) return;
        power.release();
        recovery.run(lock && private_screen, lock_session,
            [&] {
                if (borrowed) {
                    restore_borrowed();
                    return;
                }
                if (restore_topology(original) == DisplayRestoration::Retained) release_display = false;
            }, [&] {
                if (!release_display || !ordinary_display_available()) return;
                verify_restored_display();
                set_privacy_device_enabled(false);
            });
        created = false; private_screen = false;
        // Another mode may be requested as soon as the restore acknowledgement is written.
        ReleaseMutex(exclusive);
        CloseHandle(exclusive);
        exclusive = nullptr;
    }
};
}
std::unique_ptr<PrivacyPlatform> privacy_platform() { return std::make_unique<WindowsPrivacy>(); }
std::unique_ptr<PrivacyPlatform> screen_off_platform() { return std::make_unique<WindowsPrivacy>(true); }
