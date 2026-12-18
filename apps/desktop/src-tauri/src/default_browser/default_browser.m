#import <AppKit/AppKit.h>
#include <stdbool.h>

static bool handles(NSString *scheme) {
    NSURL *example = [NSURL URLWithString:[scheme stringByAppendingString:@"://example.com/"]];
    NSURL *handler = [NSWorkspace.sharedWorkspace URLForApplicationToOpenURL:example];
    return [handler.URLByResolvingSymlinksInPath isEqual:NSBundle.mainBundle.bundleURL.URLByResolvingSymlinksInPath];
}

bool remoteai_is_default_browser(void) {
    @autoreleasepool {
        return handles(@"https") && handles(@"http");
    }
}

typedef enum { Accepted, Cancelled, Failed } RequestResult;

API_AVAILABLE(macos(12.0))
static RequestResult requestScheme(NSString *scheme) {
    if (handles(scheme)) return Accepted;
    dispatch_semaphore_t finished = dispatch_semaphore_create(0);
    __block RequestResult result = Failed;
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSWorkspace.sharedWorkspace setDefaultApplicationAtURL:NSBundle.mainBundle.bundleURL
                                          toOpenURLsWithScheme:scheme completionHandler:^(NSError *error) {
            if (!error) result = Accepted;
            else if ([error.domain isEqualToString:NSCocoaErrorDomain] && error.code == NSUserCancelledError)
                result = Cancelled;
            dispatch_semaphore_signal(finished);
        }];
    });
    if (dispatch_semaphore_wait(finished, dispatch_time(DISPATCH_TIME_NOW, 120 * NSEC_PER_SEC)))
        return Failed;
    return result;
}

// Called only from a blocking worker. The main queue remains free to present the consent dialog.
bool remoteai_request_default_browser(void) {
    @autoreleasepool {
        if (@available(macOS 12.0, *)) {
            RequestResult https = requestScheme(@"https");
            // Respect a declined prompt without immediately asking for the other scheme.
            if (https != Accepted) return https == Cancelled;
            return requestScheme(@"http") != Failed;
        }
        NSURL *settings = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.general"];
        return [NSWorkspace.sharedWorkspace openURL:settings];
    }
}
