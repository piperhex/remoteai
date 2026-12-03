#pragma once
#include <windows.h>
#include <sddl.h>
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
public:
    void refresh() {
        if (!screen_off_requested()) { release(); return; }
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
            // The previous explicit monitor-off command can survive a topology switch.
            // The caller has verified that only the virtual target is active.
            send_monitor_power(-1);
        }
    }
    void release() {
        if (!isolated) return;
        if (!ResetEvent(isolated) || !SetThreadExecutionState(ES_CONTINUOUS))
            throw std::runtime_error("virtual output power release failed");
        CloseHandle(isolated);
        isolated = nullptr;
        retain_screen_power();
    }
};
