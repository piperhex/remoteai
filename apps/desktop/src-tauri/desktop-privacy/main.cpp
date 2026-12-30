#include "platform.hpp"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <queue>
#include <thread>
#include <string_view>

namespace {
#ifndef PRIVACY_LEASE_MS
#define PRIVACY_LEASE_MS 20000
#endif
constexpr auto lease = std::chrono::milliseconds(PRIVACY_LEASE_MS);
constexpr auto power_check_interval = std::chrono::milliseconds(250);
struct Inbox {
    std::mutex mutex;
    std::condition_variable changed;
    std::queue<std::string> commands;
    bool closed = false;
};
void read_commands(const std::shared_ptr<Inbox>& inbox) {
    std::string line;
    while (std::getline(std::cin, line) && line.size() <= 32) {
        std::lock_guard lock(inbox->mutex);
        if (inbox->commands.size() >= 32) break;
        inbox->commands.push(line);
        inbox->changed.notify_one();
    }
    std::lock_guard lock(inbox->mutex);
    inbox->closed = true;
    inbox->changed.notify_one();
}
void watch(PrivacyPlatform& platform, bool lock_on_disconnect) {
    auto inbox = std::make_shared<Inbox>();
    std::thread(read_commands, inbox).detach();
    auto deadline = std::chrono::steady_clock::now() + lease;
    for (;;) {
        const auto wake = platform.follow_screen_power()
            ? std::min(deadline, std::chrono::steady_clock::now() + power_check_interval) : deadline;
        std::unique_lock lock(inbox->mutex);
        const bool received = inbox->changed.wait_until(lock, wake, [&] {
            return inbox->closed || !inbox->commands.empty();
        });
        if (!received && std::chrono::steady_clock::now() < deadline) continue;
        if (!received || (inbox->closed && inbox->commands.empty())) { platform.restore(lock_on_disconnect); return; }
        auto command = inbox->commands.front(); inbox->commands.pop(); lock.unlock();
        deadline = std::chrono::steady_clock::now() + lease;
        if (command == "ping") { platform.verify(); continue; }
        if (command == "verify") { platform.verify(); std::cout << "ok" << std::endl; continue; }
        if (command == "rotate" && platform.rotate()) {
            std::cout << "ok" << std::endl; continue;
        }
        if (command == "commit") {
            platform.commit(); std::cout << "ok" << std::endl; continue;
        }
        if (command == "disable" || command == "cancel") {
            platform.restore(false); std::cout << "ok" << std::endl; return;
        }
        platform.restore(lock_on_disconnect); return;
    }
}
[[noreturn]] void finish(std::unique_ptr<PrivacyPlatform>& platform, int code) {
    platform.reset();
    std::cout.flush(); std::cerr.flush();
    // A stdin reader may still be blocked after manual disable. Do not run iostream static
    // destructors concurrently with that reader; all owned display resources are released above.
    std::_Exit(code);
}
}
int main(int argc, char** argv) {
    if (platform_command(argc, argv)) return 0;
    std::unique_ptr<PrivacyPlatform> platform;
    if (argc == 1) platform = privacy_platform();
#ifdef _WIN32
    else if (argc == 2 && std::string_view(argv[1]) == "--screen-off-capture") platform = screen_off_platform();
#endif
    else if (argc == 5 && std::string_view(argv[1]) == "--extend") {
        try { platform = extension_platform(ExtensionMode::parse(argv[2], argv[3], argv[4])); }
        catch (const std::invalid_argument&) { return 2; }
    }
    else return 2;
    bool ready = false;
    try {
        std::cout << platform->prepare() << std::endl;
        ready = true;
        watch(*platform, argc == 1);
        finish(platform, 0);
    } catch (const std::exception& error) {
        if (argc == 5 && !ready) {
            const std::string_view cause(error.what());
            const bool busy = cause == "virtual display busy" || cause == "virtual display already enabled"
                || cause == "extension requires a separate desktop";
            const bool mode = cause == "extension mode change failed" || cause == "extension resolution or refresh unavailable"
                || cause == "extension output mode changed";
            std::cout << (busy ? "!busy" : mode ? "!mode" : "!driver") << std::endl;
        }
        // Diagnostics stay on the host; the IPC boundary returns fixed user-facing messages.
        std::cerr << "privacy helper: " << error.what() << std::endl;
        // Keep ownership of the virtual display until locking and restoration succeed.
        // In particular, releasing a macOS virtual display on a failed lock can expose the desktop.
        for (;;) {
            try { platform->restore(argc == 1); break; }
            catch (const std::exception& cleanup) {
                std::cerr << "privacy recovery: " << cleanup.what() << std::endl;
                std::this_thread::sleep_for(std::chrono::seconds(1));
            }
        }
        finish(platform, 1);
    }
}
