#pragma once
#include <charconv>
#include <cstdint>
#include <stdexcept>
#include <string>
#include <string_view>

struct ExtensionMode {
    unsigned width, height, fps;
    static unsigned number(std::string_view value) {
        unsigned result = 0;
        const auto end = value.data() + value.size();
        const auto parsed = std::from_chars(value.data(), end, result);
        if (parsed.ec != std::errc{} || parsed.ptr != end) throw std::invalid_argument("invalid extension mode");
        return result;
    }
    static ExtensionMode parse(const char* w, const char* h, const char* hz) {
        const auto width = number(w), height = number(h), fps = number(hz);
        if (width < 320 || height < 320 || width > 4096 || height > 4096 || width % 2 || height % 2
            || width * height > 4096 * 2304 || fps < 24 || fps > 144)
            throw std::invalid_argument("unsupported extension mode");
        return {width, height, fps};
    }

    // The packaged driver normally exposes only its installation-time, 60 Hz privacy modes.
    // Include both orientations in this lease so rotation does not require disabling the device.
    std::string settings() const {
        auto resolution = [&](unsigned w, unsigned h) {
            return "<resolution><width>" + std::to_string(w) + "</width><height>" + std::to_string(h)
                + "</height><refresh_rate>" + std::to_string(fps) + "</refresh_rate></resolution>";
        };
        return R"(<?xml version="1.0" encoding="utf-8"?>
<vdd_settings>
    <monitors><count>1</count></monitors>
    <gpu><friendlyname>default</friendlyname></gpu>
    <resolutions>)" + resolution(width, height) + (width == height ? "" : resolution(height, width)) + R"(
    </resolutions>
    <options>
        <CustomEdid>false</CustomEdid>
        <HardwareCursor>true</HardwareCursor>
        <logging>false</logging>
        <debuglogging>false</debuglogging>
    </options>
</vdd_settings>
)";
    }
};
