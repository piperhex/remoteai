#pragma once
#include <windows.h>
#include <powrprof.h>
#include <powersetting.h>
#include <sddl.h>
#include <atomic>
#include <cstring>
#include <stdexcept>

inline bool start_hidden() {
    wchar_t value[2]{};
    return GetEnvironmentVariableW(L"CSW_PRIVACY_START_HIDDEN", value, 2) == 1 && value[0] == L'1';
}

// The device's explicit power choice belongs to the interactive host, not this capture lease.
inline bool screen_off_requested() {
    HANDLE event = OpenEventW(SYNCHRONIZE, FALSE, L"Local\\RemoteAI.ScreenPower.Off");
    if (!event) return false;
    const bool off = WaitForSingleObject(event, 0) == WAIT_OBJECT_0;
    CloseHandle(event);
    return off;
}

inline void send_monitor_power(LPARAM state) {
    HWND target = FindWindowW(L"Progman", nullptr);
    if (!target) target = GetDesktopWindow();
    if (!SendMessageTimeoutW(target, WM_SYSCOMMAND, SC_MONITORPOWER, state,
        SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT, 2000, nullptr))
        throw std::runtime_error("display power switch failed");
}

inline void retain_screen_power() {
    if (screen_off_requested()) send_monitor_power(2);
}

// The interactive power controller may keep a verified, isolated virtual output awake.
// SYSTEM owns the writer in unattended sessions. The signed-in user only needs to observe it.
class VirtualOutputPower {
    HANDLE isolated = nullptr;
    HPOWERNOTIFY notification = nullptr;
    // One guardian per process. A power callback must never access a destroyed layout or wake a display.
    inline static std::atomic_bool asleep{false};
    static ULONG CALLBACK changed(void*, ULONG type, void* data) {
        if (type != PBT_POWERSETTINGCHANGE || !data) return ERROR_SUCCESS;
        const auto* setting = static_cast<const POWERBROADCAST_SETTING*>(data);
        if (setting->PowerSetting == GUID_CONSOLE_DISPLAY_STATE && setting->DataLength == sizeof(DWORD)) {
            DWORD state{};
            std::memcpy(&state, setting->Data, sizeof(state));
            asleep.store(state == PowerMonitorOff);
        }
        return ERROR_SUCCESS;
    }
    void observe() {
        DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS subscription{changed, nullptr};
        if (PowerSettingRegisterNotification(&GUID_CONSOLE_DISPLAY_STATE, DEVICE_NOTIFY_CALLBACK,
            &subscription, &notification) != ERROR_SUCCESS)
            throw std::runtime_error("virtual output power observation unavailable");
    }
public:
    bool active() const { return isolated != nullptr; }
    bool needs_wake() const { return isolated && asleep.load(); }
    void refresh() {
        if (!screen_off_requested()) { release(); return; }
        const bool first = !isolated;
        if (!isolated) {
            PSECURITY_DESCRIPTOR descriptor = nullptr;
            if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
                L"D:(A;;GA;;;SY)(A;;GA;;;OW)(A;;0x00100000;;;IU)", SDDL_REVISION_1, &descriptor, nullptr))
                throw std::runtime_error("virtual output permissions unavailable");
            SECURITY_ATTRIBUTES attributes{sizeof(attributes), descriptor, FALSE};
            isolated = CreateEventW(&attributes, TRUE, TRUE, L"Local\\RemoteAI.ScreenPower.VirtualOnly");
            LocalFree(descriptor);
            if (!isolated || !SetEvent(isolated)) throw std::runtime_error("virtual output ownership unavailable");
            if (!SetThreadExecutionState(ES_CONTINUOUS | ES_DISPLAY_REQUIRED))
                throw std::runtime_error("virtual output power unavailable");
            observe();
        }
        // A monitor-power wake can light the console for just one second. Reset its idle
        // timer after isolation, including when Windows completes an earlier off request late.
        if ((asleep.exchange(false) || first) && !SetThreadExecutionState(ES_DISPLAY_REQUIRED))
            throw std::runtime_error("virtual output idle timer reset failed");
    }
    void release() {
        if (!isolated) return;
        if (notification) {
            if (PowerSettingUnregisterNotification(notification) != ERROR_SUCCESS)
                throw std::runtime_error("virtual output power observation cleanup failed");
            notification = nullptr;
        }
        if (!ResetEvent(isolated) || !SetThreadExecutionState(ES_CONTINUOUS))
            throw std::runtime_error("virtual output power release failed");
        CloseHandle(isolated);
        isolated = nullptr;
        retain_screen_power();
    }
};
