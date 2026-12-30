#pragma once
#include <windows.h>
#include <string>
#include <vector>
#include <filesystem>

void require_owned_driver();
void configure_driver_folder(const std::filesystem::path& folder);
void ensure_privacy_driver();
void set_privacy_device_enabled(bool enabled);
std::wstring privacy_device_instance();
std::vector<std::wstring> capture_virtual_devices();
