#pragma once
#include <memory>
#include <string>

// Each implementation owns only the display created for this privacy session.
class PrivacyPlatform {
public:
    virtual ~PrivacyPlatform() = default;
    virtual std::string prepare() = 0;
    virtual void commit() = 0;
    virtual void verify() = 0;
    virtual bool rotate() { return false; }
    virtual bool follow_screen_power() { return false; }
    virtual void restore(bool lock) = 0;
};
std::unique_ptr<PrivacyPlatform> privacy_platform();
#ifdef _WIN32
#include "extension_mode.hpp"
std::unique_ptr<PrivacyPlatform> extension_platform(ExtensionMode mode);
std::unique_ptr<PrivacyPlatform> screen_off_platform();
#endif
bool platform_command(int argc, char** argv);
