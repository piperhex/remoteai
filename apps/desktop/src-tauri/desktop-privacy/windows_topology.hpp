#pragma once
#include "windows_desktop.hpp"
#include "windows_driver.hpp"
#include <algorithm>
#include <cwctype>
#include <stdexcept>
#include <vector>

// Query both modes through the same input desktop and device-instance checks.
// Never identify our output by a generic name or by being the most recent arrival.
namespace remote_display {
struct Topology {
    std::vector<DISPLAYCONFIG_PATH_INFO> paths;
    std::vector<DISPLAYCONFIG_MODE_INFO> modes;
};
inline Topology topology(UINT32 flags = QDC_ONLY_ACTIVE_PATHS) {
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
inline std::wstring source_name(const DISPLAYCONFIG_PATH_INFO& path) {
    InputDesktopScope desktop;
    DISPLAYCONFIG_SOURCE_DEVICE_NAME name{};
    name.header = {DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME, sizeof(name), path.sourceInfo.adapterId, path.sourceInfo.id};
    if (DisplayConfigGetDeviceInfo(&name.header)) throw std::runtime_error("display identity unavailable");
    return name.viewGdiDeviceName;
}
inline bool matches_adapter(const DISPLAYCONFIG_PATH_INFO& path, std::wstring instance) {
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
inline bool owned_adapter(const DISPLAYCONFIG_PATH_INFO& path) {
    return matches_adapter(path, privacy_device_instance());
}
inline std::string display_id(const std::wstring& selected) {
    std::string name;
    for (const auto ch : selected) {
        if (ch > 127) throw std::runtime_error("invalid display identifier");
        name.push_back(static_cast<char>(ch));
    }
    return name;
}
inline void apply(Topology& value) {
    InputDesktopScope desktop;
    const auto result = SetDisplayConfig(static_cast<UINT32>(value.paths.size()), value.paths.data(),
        static_cast<UINT32>(value.modes.size()), value.modes.data(),
        SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES);
    if (result) throw std::runtime_error("display configuration failed: " + std::to_string(result));
}
inline bool same_target(const DISPLAYCONFIG_PATH_INFO& left, const DISPLAYCONFIG_PATH_INFO& right) {
    const auto& a = left.targetInfo;
    const auto& b = right.targetInfo;
    return a.adapterId.LowPart == b.adapterId.LowPart && a.adapterId.HighPart == b.adapterId.HighPart && a.id == b.id;
}
inline HANDLE acquire_display() {
    const auto mutex = CreateMutexW(nullptr, FALSE, L"Global\\RemoteAI.PrivacyDisplay");
    const auto result = mutex ? WaitForSingleObject(mutex, 2000) : WAIT_FAILED;
    if (result == WAIT_OBJECT_0 || result == WAIT_ABANDONED) return mutex;
    if (mutex) CloseHandle(mutex);
    throw std::runtime_error("virtual display busy");
}
}
