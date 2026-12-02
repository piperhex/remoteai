#include "windows_driver_package.hpp"
#include <windows.h>
#include <shlobj.h>
#include <array>
#include <stdexcept>

namespace {
void write_resource(const std::filesystem::path& folder, const wchar_t* name, WORD id) {
    const auto resource = FindResourceW(nullptr, MAKEINTRESOURCEW(id), MAKEINTRESOURCEW(10));
    const auto size = resource ? SizeofResource(nullptr, resource) : 0;
    const auto data = resource ? LockResource(LoadResource(nullptr, resource)) : nullptr;
    if (!size || !data) throw std::runtime_error("embedded display driver missing");
    std::array<wchar_t, MAX_PATH> temporary{};
    if (!GetTempFileNameW(folder.c_str(), L"vdd", 0, temporary.data()))
        throw std::runtime_error("display driver staging unavailable");
    const auto file = CreateFileW(temporary.data(), GENERIC_WRITE, 0, nullptr, TRUNCATE_EXISTING,
        FILE_ATTRIBUTE_NORMAL, nullptr);
    DWORD written = 0;
    bool complete = file != INVALID_HANDLE_VALUE;
    if (complete) {
        complete = WriteFile(file, data, size, &written, nullptr) && written == size;
        if (!CloseHandle(file)) complete = false;
    }
    if (complete && MoveFileExW(temporary.data(), (folder / name).c_str(),
        MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)) return;
    if (!DeleteFileW(temporary.data())) OutputDebugStringW(L"Display driver staging cleanup failed");
    throw std::runtime_error("display driver extraction failed");
}
}

std::filesystem::path machine_display_driver_directory() {
    PWSTR programs = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_ProgramFilesX64, 0, nullptr, &programs)))
        throw std::runtime_error("machine program directory unavailable");
    const auto folder = std::filesystem::path(programs) / L"Remote AI Virtual Display";
    CoTaskMemFree(programs);
    return folder;
}

std::filesystem::path unpack_display_driver() {
    const auto folder = machine_display_driver_directory();
    if (!CreateDirectoryW(folder.c_str(), nullptr) && GetLastError() != ERROR_ALREADY_EXISTS)
        throw std::runtime_error("machine driver directory unavailable");
    const auto attributes = GetFileAttributesW(folder.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY)
        || (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) throw std::runtime_error("invalid machine driver directory");
    write_resource(folder, L"MttVDD.inf", 101);
    write_resource(folder, L"MttVDD.dll", 102);
    write_resource(folder, L"mttvdd.cat", 103);
    write_resource(folder, L"vdd_settings.xml", 104);
    write_resource(folder, L"LICENSE.txt", 105);
    return folder;
}
