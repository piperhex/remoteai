#import <WebKit/WebKit.h>

// Pausing first keeps an ordinary player paused after the user returns to the browser.
// Suspending also blocks a page or embedded player from immediately starting again.
void set_browser_media_suspended(WKWebView *view, bool suspended) {
    // WebKit on macOS 13 invokes the presentation completion even when the SDK marks it nullable.
    void (^done)(void) = ^{};
    if (@available(macOS 12.0, *)) {
        if (suspended) {
            [view pauseAllMediaPlaybackWithCompletionHandler:done];
            [view closeAllMediaPresentationsWithCompletionHandler:done];
        }
        [view setAllMediaPlaybackSuspended:suspended completionHandler:done];
#if __MAC_OS_X_VERSION_MIN_REQUIRED < 120000
    } else if (@available(macOS 11.3, *)) {
        if (suspended) {
            [view pauseAllMediaPlayback:done];
            [view closeAllMediaPresentations];
            [view suspendAllMediaPlayback:done];
        } else {
            [view resumeAllMediaPlayback:done];
        }
    } else {
        NSString *script = suspended
            ? @"window.dispatchEvent(new Event('remoteai:pause-browser-media'))"
            : @"window.dispatchEvent(new Event('remoteai:allow-browser-media'))";
        [view evaluateJavaScript:script completionHandler:nil];
#endif
    }
}
