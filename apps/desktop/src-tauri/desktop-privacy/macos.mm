#include "platform.hpp"
#include "recovery.hpp"
#import "CGVirtualDisplayPrivate.h"
#include <dlfcn.h>
#include <csignal>
#include <fcntl.h>
#include <sys/file.h>
#include <unistd.h>
#include <array>
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <thread>
#include <vector>

namespace {
using EnableDisplay = CGError (*)(CGDisplayConfigRef, CGDirectDisplayID, bool);
using LockScreen = void (*)();
struct Screen {
    CGDirectDisplayID id;
    CGPoint origin;
    CGDirectDisplayID mirror;
    CGDisplayModeRef mode;
};
std::vector<CGDirectDisplayID> active_displays(bool online = false) {
    std::array<CGDirectDisplayID, 64> ids{}; uint32_t count = 0;
    const auto result = online ? CGGetOnlineDisplayList(static_cast<uint32_t>(ids.size()), ids.data(), &count)
        : CGGetActiveDisplayList(static_cast<uint32_t>(ids.size()), ids.data(), &count);
    if (result != kCGErrorSuccess)
        throw std::runtime_error("display enumeration failed");
    return {ids.begin(), ids.begin() + count};
}
void check(CGError error) {
    if (error != kCGErrorSuccess) throw std::runtime_error("display configuration failed");
}
bool locked() {
    const auto session = CGSessionCopyCurrentDictionary();
    if (!session) return false;
    const auto value = CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked"));
    const bool result = value && CFGetTypeID(value) == CFBooleanGetTypeID()
        && CFBooleanGetValue(static_cast<CFBooleanRef>(value));
    CFRelease(session); return result;
}
class DisplayLock {
    int exclusive = -1;
public:
    void acquire() {
        const auto path = std::string("/tmp/remote-ai-privacy-") + std::to_string(getuid()) + ".lock";
        exclusive = open(path.c_str(), O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
        if (exclusive < 0 || flock(exclusive, LOCK_EX | LOCK_NB)) throw std::runtime_error("virtual display busy");
    }
    ~DisplayLock() { if (exclusive >= 0) close(exclusive); }
};
class MacPrivacy final : public PrivacyPlatform {
    DisplayLock exclusive;
    std::vector<Screen> original;
    CGVirtualDisplay* display = nil;
    EnableDisplay enable = nullptr;
    LockScreen lock_screen = nullptr;
    bool private_screen = false;
    PrivacyRecovery recovery;
    void configure(bool restore) {
        CGDisplayConfigRef configuration = nullptr;
        check(CGBeginDisplayConfiguration(&configuration));
        try {
            for (const auto& screen : original) check(enable(configuration, screen.id, restore));
            if (!restore) check(CGConfigureDisplayOrigin(configuration, display.displayID, 0, 0));
            check(CGCompleteDisplayConfiguration(configuration, kCGConfigureForSession));
        } catch (...) { CGCancelDisplayConfiguration(configuration); throw; }
    }
    void restore_layout() {
        CGDisplayConfigRef configuration = nullptr;
        check(CGBeginDisplayConfiguration(&configuration));
        try {
            for (const auto& screen : original) {
                check(CGConfigureDisplayOrigin(configuration, screen.id,
                    static_cast<int32_t>(screen.origin.x), static_cast<int32_t>(screen.origin.y)));
                if (screen.mode) check(CGConfigureDisplayWithDisplayMode(configuration, screen.id, screen.mode, nullptr));
                check(CGConfigureDisplayMirrorOfDisplay(configuration, screen.id, screen.mirror));
            }
            check(CGCompleteDisplayConfiguration(configuration, kCGConfigureForSession));
        } catch (...) { CGCancelDisplayConfiguration(configuration); throw; }
    }
    void confirm_lock() {
        if (locked()) return;
        lock_screen();
        for (int attempt = 0; attempt < 100; ++attempt) {
            if (locked()) return;
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        }
        throw std::runtime_error("lock not confirmed");
    }
public:
    ~MacPrivacy() override {
        for (const auto& screen : original) if (screen.mode) CFRelease(screen.mode);
    }
    std::string prepare() override {
        @autoreleasepool {
            exclusive.acquire();
            // Private symbols are checked before modifying any display. Keep frameworks loaded for the session.
            const auto graphics = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY);
            const auto login = dlopen("/System/Library/PrivateFrameworks/login.framework/login", RTLD_LAZY);
            enable = graphics ? reinterpret_cast<EnableDisplay>(dlsym(graphics, "CGSConfigureDisplayEnabled")) : nullptr;
            lock_screen = login ? reinterpret_cast<LockScreen>(dlsym(login, "SACLockScreenImmediate")) : nullptr;
            if (!enable || !lock_screen || !NSClassFromString(@"CGVirtualDisplay"))
                throw std::runtime_error("privacy unavailable on this macOS");
            for (const auto id : active_displays(true)) {
                if (CGDisplayIsActive(id) || CGDisplayIsInMirrorSet(id))
                    original.push_back({id, CGDisplayBounds(id).origin, CGDisplayMirrorsDisplay(id), CGDisplayCopyDisplayMode(id)});
            }
            if (original.empty()) throw std::runtime_error("no original desktop");
            CGVirtualDisplayDescriptor* descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
            [descriptor setDispatchQueue:dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0)];
            [descriptor setName:@"Remote AI Privacy Display"];
            [descriptor setMaxPixelsWide:2560]; [descriptor setMaxPixelsHigh:1440];
            [descriptor setSizeInMillimeters:CGSizeMake(600, 340)];
            [descriptor setVendorID:0x4353]; [descriptor setProductID:0x5750]; [descriptor setSerialNum:1];
            display = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:descriptor];
            CGVirtualDisplaySettings* settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
            CGVirtualDisplayMode* mode = [[NSClassFromString(@"CGVirtualDisplayMode") alloc]
                initWithWidth:2560 height:1440 refreshRate:60];
            [settings setModes:@[mode]]; [settings setHiDPI:0];
            if (!display || ![display applySettings:settings]) throw std::runtime_error("virtual display creation failed");
            return "macos:" + std::to_string(display.displayID);
        }
    }
    void commit() override {
        private_screen = true;
        configure(false);
        verify();
    }
    void verify() override {
        if (!private_screen) return;
        const auto active = active_displays();
        if (active.size() != 1 || active[0] != display.displayID)
            throw std::runtime_error("physical display still active");
    }
    void restore(bool lock) override {
        if (!display) return;
        recovery.run(lock && private_screen, [&] { confirm_lock(); },
            [&] { configure(true); restore_layout(); }, [&] { display = nil; });
        private_screen = false;
    }
};

// Extensions use a separate identity and never disable, reposition or restore another screen.
// Dropping our last strong reference removes just the tablet, including on a broken parent pipe.
CGVirtualDisplay* virtual_output(ExtensionMode mode, bool desktop) {
    CGVirtualDisplayDescriptor* descriptor = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
    if (!descriptor) throw std::runtime_error("virtual display unavailable");
    const auto edge = std::max(mode.width, mode.height);
    [descriptor setDispatchQueue:dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0)];
    [descriptor setName:desktop ? @"Remote AI Desktop" : @"Remote AI Tablet"];
    [descriptor setMaxPixelsWide:edge];
    [descriptor setMaxPixelsHigh:edge];
    [descriptor setSizeInMillimeters:CGSizeMake(mode.width * 0.2, mode.height * 0.2)];
    [descriptor setVendorID:0x4353];
    [descriptor setProductID:desktop ? 0x5744 : 0x5754];
    [descriptor setSerialNum:desktop ? 3 : 2];
    CGVirtualDisplay* output = [[NSClassFromString(@"CGVirtualDisplay") alloc] initWithDescriptor:descriptor];
    if (!output) throw std::runtime_error("virtual display creation failed");
    return output;
}
void apply_timing(CGVirtualDisplay* display, ExtensionMode mode) {
    CGVirtualDisplaySettings* settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
    CGVirtualDisplayMode* timing = [[NSClassFromString(@"CGVirtualDisplayMode") alloc]
        initWithWidth:mode.width height:mode.height refreshRate:mode.fps];
    if (!settings || !timing) throw std::runtime_error("extension resolution or refresh unavailable");
    [settings setModes:@[timing]];
    [settings setHiDPI:0];
    if (![display applySettings:settings]) throw std::runtime_error("extension mode change failed");
}
bool matches_timing(CGDirectDisplayID id, ExtensionMode mode) {
    const auto current = CGDisplayCopyDisplayMode(id);
    if (!current) return false;
    const auto hz = CGDisplayModeGetRefreshRate(current);
    const bool matches = CGDisplayModeGetPixelWidth(current) == mode.width
        && CGDisplayModeGetPixelHeight(current) == mode.height
        && (hz == 0 || std::abs(hz - mode.fps) < 1);
    CFRelease(current);
    return matches;
}
template<typename Predicate>
bool wait_for_display(Predicate ready) {
    for (int attempt = 0; attempt < 100; ++attempt) {
        CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.05, false);
        if (ready()) return true;
    }
    return false;
}
class MacExtension final : public PrivacyPlatform {
    DisplayLock exclusive;
    ExtensionMode mode;
    CGVirtualDisplay* desktop = nil;
    CGVirtualDisplay* display = nil;
    CGDirectDisplayID primary = kCGNullDirectDisplay;
    std::vector<CGDirectDisplayID> originals;

    bool ready() const {
        const auto id = display.displayID;
        if (!id || !CGDisplayIsActive(id) || CGDisplayIsMain(id) || CGDisplayIsInMirrorSet(id)
            || CGMainDisplayID() != primary || locked()) return false;
        const auto area = CGDisplayBounds(id);
        for (const auto original : originals) {
            if (!CGDisplayIsActive(original) || CGRectIntersectsRect(area, CGDisplayBounds(original))) return false;
        }
        return matches_timing(id, mode);
    }
    void apply() {
        apply_timing(display, mode);
        if (!wait_for_display([&] { return ready(); })) throw std::runtime_error("extension output mode changed");
    }
    void preserve_headless_desktop() {
        // WindowServer removes its synthetic 'unkn'/'virt' screen as soon as a real output arrives.
        // Keep the same desktop size and never offer this temporary primary to the receiver.
        if (originals.size() != 1 || !CGDisplayIsBuiltin(primary)
            || CGDisplayVendorNumber(primary) != 0x756e6b6e || CGDisplayModelNumber(primary) != 0x76697274) return;
        const auto area = CGDisplayBounds(primary).size;
        if (area.width < 320 || area.width > 8192 || area.height < 320 || area.height > 8192)
            throw std::runtime_error("extension requires a separate desktop");
        const ExtensionMode base{static_cast<unsigned>(area.width), static_cast<unsigned>(area.height), 60};
        desktop = virtual_output(base, true);
        apply_timing(desktop, base);
        primary = desktop.displayID;
        if (!wait_for_display([&] { return CGDisplayIsMain(primary) && matches_timing(primary, base); }))
            throw std::runtime_error("extension requires a separate desktop");
        originals = {primary};
    }
public:
    explicit MacExtension(ExtensionMode requested) : mode(requested) {}
    std::string prepare() override {
        @autoreleasepool {
            exclusive.acquire();
            primary = CGMainDisplayID();
            originals = active_displays();
            if (!primary || originals.empty() || locked())
                throw std::runtime_error("extension requires a separate desktop");
            preserve_headless_desktop();
            display = virtual_output(mode, false);
            apply();
            return "macos:" + std::to_string(display.displayID);
        }
    }
    bool rotate() override {
        @autoreleasepool {
            std::swap(mode.width, mode.height);
            apply();
            return true;
        }
    }
    void verify() override {
        if (!ready()) throw std::runtime_error("extension output mode changed");
    }
    void commit() override { verify(); }
    void restore(bool) override {
        const auto id = display.displayID;
        display = nil;
        if (desktop && id) {
            // WindowServer snapshots the last settled layout for its headless fallback.
            // Releasing both outputs in the same reconfiguration can leave a phantom screen.
            wait_for_display([&] { return !CGDisplayIsOnline(id); });
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, 1.5, false);
        }
        desktop = nil;
    }
};
}
std::unique_ptr<PrivacyPlatform> privacy_platform() { return std::make_unique<MacPrivacy>(); }
std::unique_ptr<PrivacyPlatform> extension_platform(ExtensionMode mode) { return std::make_unique<MacExtension>(mode); }
bool platform_command(int, char**) {
    // A parent crash can close stdout between commit and its acknowledgement. Keep the
    // guardian alive to read EOF and lock before the virtual display is released.
    std::signal(SIGPIPE, SIG_IGN);
    return false;
}
