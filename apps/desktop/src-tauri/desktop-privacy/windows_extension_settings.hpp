#pragma once
#include "extension_mode.hpp"
#include "windows_driver.hpp"
#include "windows_driver_package.hpp"
#include <cfgmgr32.h>
#include <cfg.h>
#include <array>
#include <stdexcept>

// The driver's mode file is read on enable, including on older installations.
// Never edit the installed privacy settings, or reuse a caller-supplied directory.
class ExtensionSettings {
    static constexpr wchar_t driver_key[] = L"SOFTWARE\\MikeTheTech\\VirtualDisplayDriver";
    std::filesystem::path folder;
    std::wstring previous;
    bool changed = false;

    static std::wstring read_path() {
        std::array<wchar_t, 32768> path{};
        DWORD size = sizeof(path);
        const auto result = RegGetValueW(HKEY_LOCAL_MACHINE, driver_key, L"VDDPATH",
            RRF_RT_REG_SZ, nullptr, path.data(), &size);
        if (result == ERROR_FILE_NOT_FOUND || result == ERROR_PATH_NOT_FOUND) return {};
        if (result != ERROR_SUCCESS) throw std::runtime_error("virtual display configuration unavailable");
        return path.data();
    }
    void stage(const std::string& xml) {
        const auto parent = machine_display_driver_directory().parent_path();
        // Use an exclusive directory under Program Files. Neither filenames nor XML come from disk.
        for (int attempt = 0; attempt < 8; ++attempt) {
            const auto path = parent / (L"Remote AI Tablet " + std::to_wstring(GetCurrentProcessId())
                + L"-" + std::to_wstring(attempt));
            if (CreateDirectoryW(path.c_str(), nullptr)) { folder = path; break; }
            if (GetLastError() != ERROR_ALREADY_EXISTS) break;
        }
        if (folder.empty()) throw std::runtime_error("extension mode directory unavailable");
        const auto file = CreateFileW((folder / L"vdd_settings.xml").c_str(), GENERIC_WRITE, 0, nullptr,
            CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
        if (file == INVALID_HANDLE_VALUE) throw std::runtime_error("extension mode file unavailable");
        DWORD written = 0;
        const bool ok = WriteFile(file, xml.data(), static_cast<DWORD>(xml.size()), &written, nullptr)
            && written == xml.size();
        if (!CloseHandle(file) || !ok) throw std::runtime_error("extension mode write failed");
    }
public:
    static bool disabled() {
        auto instance = privacy_device_instance();
        DEVINST node{};
        ULONG status = 0, problem = 0;
        if (instance.empty() || CM_Locate_DevNodeW(&node, instance.data(), CM_LOCATE_DEVNODE_NORMAL) != CR_SUCCESS
            || CM_Get_DevNode_Status(&status, &problem, node, 0) != CR_SUCCESS)
            throw std::runtime_error("virtual display state unavailable");
        return (status & DN_HAS_PROBLEM) && problem == CM_PROB_DISABLED;
    }
    void prepare(ExtensionMode mode) {
        require_owned_driver();
        if (!disabled()) throw std::runtime_error("virtual display already enabled");
        previous = read_path();
        stage(mode.settings());
        configure_driver_folder(folder);
        changed = true;
    }
    void restore() {
        if (!changed) return;
        if (read_path() == folder.wstring()) {
            const auto result = previous.empty()
                ? RegDeleteKeyValueW(HKEY_LOCAL_MACHINE, driver_key, L"VDDPATH")
                : RegSetKeyValueW(HKEY_LOCAL_MACHINE, driver_key, L"VDDPATH", REG_SZ, previous.c_str(),
                    static_cast<DWORD>((previous.size() + 1) * sizeof(wchar_t)));
            if (result != ERROR_SUCCESS) throw std::runtime_error("virtual display settings restore failed");
        }
        changed = false;
    }
    ~ExtensionSettings() {
        if (folder.empty() || changed) return;
        DeleteFileW((folder / L"vdd_settings.xml").c_str());
        RemoveDirectoryW(folder.c_str());
    }
};
