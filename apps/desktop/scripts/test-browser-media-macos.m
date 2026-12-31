// From apps/desktop on macOS 12 or newer:
// xcrun clang -Wall -Werror -fobjc-arc -mmacosx-version-min=12.0 -framework AppKit -framework WebKit \
//   scripts/test-browser-media-macos.m src-tauri/src/provider_browser/media/playback.m -o /tmp/check-browser-media
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

extern void set_browser_media_suspended(WKWebView *view, bool suspended);

static void pump(double seconds) {
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:seconds];
    while (until.timeIntervalSinceNow > 0) {
        @autoreleasepool {
            [[NSRunLoop mainRunLoop] runMode:NSDefaultRunLoopMode
                                  beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
        }
    }
}

static WKWebView *makePage(NSWindow *window) {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    config.mediaTypesRequiringUserActionForPlayback = WKAudiovisualMediaTypeNone;
    WKWebView *page = [[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:config];
    [window.contentView addSubview:page];
    // Unmuted silent PCM tests the media pipeline without playing audible sound on a user's Mac.
    NSString *html = @"<!doctype html><video playsinline loop></video><script>"
        "const b=new ArrayBuffer(960044),d=new DataView(b);"
        "for(const [offset,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) "
        "for(let i=0;i<s.length;i++)d.setUint8(offset+i,s.charCodeAt(i));"
        "for(const [o,n] of [[4,b.byteLength-8],[16,16],[24,16000],[28,32000],[40,b.byteLength-44]])"
        "d.setUint32(o,n,true);"
        "for(const [o,n] of [[20,1],[22,1],[32,2],[34,16]])d.setUint16(o,n,true);"
        "const player=document.querySelector('video');"
        "player.src=URL.createObjectURL(new Blob([b],{type:'audio/wav'}));player.play();</script>";
    [page loadHTMLString:html baseURL:nil];
    return page;
}

static void verify(BOOL ok, const char *step) {
    if (!ok) {
        fprintf(stderr, "Failed: %s\n", step);
        exit(1);
    }
    printf("Passed: %s\n", step);
}

static void waitForPlayback(WKWebView *page, WKMediaPlaybackState expected, const char *step) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:8];
    __block WKMediaPlaybackState state = WKMediaPlaybackStateNone;
    while (state != expected && deadline.timeIntervalSinceNow > 0) {
        __block BOOL replied = NO;
        [page requestMediaPlaybackStateWithCompletionHandler:^(WKMediaPlaybackState result) {
            state = result;
            replied = YES;
        }];
        while (!replied && deadline.timeIntervalSinceNow > 0) pump(.02);
        if (state != expected) pump(.05);
    }
    verify(state == expected, step);
}

static double position(WKWebView *page) {
    __block NSNumber *time;
    [page evaluateJavaScript:@"player.currentTime" completionHandler:^(id value, NSError *error) {
        time = value;
    }];
    for (int i = 0; i < 100 && !time; i++) pump(.02);
    return time ? time.doubleValue : -1;
}

static void checkDismissal(WKWebView *page, WKWebView *other) {
    waitForPlayback(page, WKMediaPlaybackStatePlaying, "video is playing");
    waitForPlayback(other, WKMediaPlaybackStatePlaying, "second tab is playing");
    set_browser_media_suspended(page, true);
    page.hidden = YES;
    waitForPlayback(page, WKMediaPlaybackStateSuspended, "browser dismissal suspended playback");
    const double stopped = position(page);
    const double continuing = position(other);
    NSString *play = @"player.play().catch(() => {});void 0";
    [page evaluateJavaScript:play completionHandler:nil];
    pump(.45);
    verify(stopped >= 0 && position(page) == stopped, "a hidden page cannot restart playback");
    verify(continuing >= 0 && position(other) > continuing, "the other tab continues playing");
    page.hidden = NO;
    set_browser_media_suspended(page, false);
    waitForPlayback(page, WKMediaPlaybackStatePaused, "returning keeps the video paused");
    [page evaluateJavaScript:play completionHandler:nil];
    waitForPlayback(page, WKMediaPlaybackStatePlaying, "manual replay works");
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(-4096, -4096, 480, 300)
            styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed = NO;
        [window orderBack:nil];
        WKWebView *other = makePage(window);
        __weak WKWebView *closed;
        @autoreleasepool {
            WKWebView *page = makePage(window);
            closed = page;
            checkDismissal(page, other);
            set_browser_media_suspended(page, true);
            [page removeFromSuperview];
            waitForPlayback(page, WKMediaPlaybackStateSuspended, "a retained, detached tab is silent");
        }
        for (int i = 0; i < 100 && closed; i++) pump(.02);
        verify(closed == nil, "the detached tab is released");
        waitForPlayback(other, WKMediaPlaybackStatePlaying, "closing one tab leaves the other playing");
        [window close];
    }
    return 0;
}
