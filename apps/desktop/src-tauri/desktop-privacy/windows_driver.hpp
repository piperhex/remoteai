#pragma once
#include <windows.h>
#include <string>
#include <vector>
void ensure_privacy_driver();
void set_privacy_device_enabled(bool enabled);
std::wstring privacy_device_instance();
std::vector<std::wstring> capture_virtual_devices();
