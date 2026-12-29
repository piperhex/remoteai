// Run in a logged-in Mac session. See docs/browser-tests.md#native-popups.
#import "../src-tauri/src/provider_browser/overlays/popup.m"

static void check(BOOL passed, NSString *reason) {
    if (passed) return;
    NSLog(@"FAIL: %@", reason);
    exit(1);
}

static void waitFor(BOOL (^ready)(void), NSString *reason) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:10];
    while (!ready()) {
        check(deadline.timeIntervalSinceNow > 0, reason);
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    }
}

static void evaluate(WKWebView *owner, NSString *script) {
    __block BOOL done = NO;
    [owner evaluateJavaScript:script completionHandler:^(id __unused value, NSError *error) {
        check(!error, error.localizedDescription);
        done = YES;
    }];
    waitFor(^BOOL { return done; }, @"Owner script timed out");
}

@interface TestDelegate : NSObject <WKUIDelegate>
@property(nonatomic) NSUInteger forwarded;
@end

@implementation TestDelegate
- (WKWebView *)webView:(WKWebView *)owner createWebViewWithConfiguration:(WKWebViewConfiguration *)config
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    self.forwarded++;
    return nil;
}
@end

static RAOverlayView *openPopup(WKWebView *owner, TestDelegate *delegate) {
    NSString *ticket = @"about:blank#remoteai-browser-overlay-fixture";
    check(prepare_browser_overlay(owner, ticket.UTF8String), @"No host");
    evaluate(owner, @"window.open('about:blank#unrelated');void 0");
    check(delegate.forwarded == 1, @"Unrelated window was intercepted");
    evaluate(owner, [NSString stringWithFormat:@"window.menu=window.open('%@');void 0", ticket]);
    RAOverlayHost *host = (RAOverlayHost *)owner.UIDelegate;
    RAOverlayView *overlay = host.overlay;
    check(overlay && overlay.hidden, @"New popup should start hidden");
    waitFor(^BOOL { return !overlay.popup.loading && matchesTicket(ticket, overlay.popup.URL); },
        @"Popup did not load the opening ticket");
    evaluate(owner, @"if (!window.menu || !menu.document.body || menu.hostOnly) throw Error('Unexpected popup realm');"
                     "menu.document.body.textContent='ready';");
    evaluate(owner, [NSString stringWithFormat:@"window.open('%@');void 0", ticket]);
    check(delegate.forwarded == 2 && host.overlay == overlay, @"Opening ticket was reusable");
    return overlay;
}

static void checkPlacement(WKWebView *owner, RAOverlayView *overlay) {
    NSView *parent = owner.superview;
    NSRect layout = owner.window.contentLayoutRect;
    BrowserRegion region = {40, 50, 210, 90};
    check(place_browser_overlay(owner, &region, 1), @"Placement failed");
    check(NSEqualRects([overlay convertRect:overlay.bounds toView:nil], layout), @"Popup ignores title bar");
    WKWebView *page = [[WKWebView alloc] initWithFrame:owner.frame configuration:owner.configuration];
    [parent addSubview:page];
    // A DOM toolbar plus bookmarks use the first 120 points of the visible viewport.
    BrowserRegion bounds = {20, 120, NSWidth(layout) - 20, NSHeight(layout) - 120};
    set_browser_content_bounds(page, bounds);
    NSRect frame = [page convertRect:page.bounds toView:nil];
    check(NSMinX(frame) == NSMinX(layout) + 20 && NSMaxX(frame) == NSMaxX(layout), @"Page lost its sidebar offset");
    check(NSMaxY(frame) == NSMaxY(layout) - 120, @"Page covered the bookmark bar");
    check(NSMinY(frame) == NSMinY(layout), @"Page left a bottom gap");
    raise_browser_overlay_above(page);
    NSPoint lastRow = NSMakePoint(60, NSMaxY(layout) - 138);
    NSPoint inside = [parent.superview convertPoint:lastRow fromView:nil];
    NSPoint outside = [parent.superview convertPoint:NSMakePoint(300, lastRow.y) fromView:nil];
    NSPoint bookmark = [parent.superview convertPoint:NSMakePoint(300, NSMaxY(layout) - 110) fromView:nil];
    check([[parent hitTest:inside] isDescendantOf:overlay.popup], @"Page covered the popup");
    check([[parent hitTest:outside] isDescendantOf:page], @"Popup blocked the live page");
    check([[parent hitTest:bookmark] isDescendantOf:owner], @"Bookmark was not clickable");
    check(place_browser_overlay(owner, NULL, 0), @"Hiding failed");
    check([[parent hitTest:inside] isDescendantOf:page] && !overlay.monitor, @"Dismissal left an input region");
    evaluate(owner, @"menu.close()");
    waitFor(^BOOL { return !overlay.superview; }, @"Closed popup was retained in the view hierarchy");
}

static void checkWindow(NSWindowStyleMask style) {
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 640, 480)
        styleMask:style backing:NSBackingStoreBuffered defer:NO];
    if (style & NSWindowStyleMaskTitled) {
        check(NSHeight(window.contentLayoutRect) < NSHeight(window.contentView.bounds), @"Missing title bar");
    }
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = YES;
    [config.userContentController addUserScript:[[WKUserScript alloc] initWithSource:@"window.hostOnly=true"
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    WKWebView *owner = [[WKWebView alloc] initWithFrame:window.contentView.bounds configuration:config];
    TestDelegate *delegate = [TestDelegate new];
    owner.UIDelegate = delegate;
    [window.contentView addSubview:owner];
    [owner loadHTMLString:@"<title>owner</title>" baseURL:nil];
    waitFor(^BOOL { return [owner.title isEqualToString:@"owner"]; }, @"Owner did not load");
    RAOverlayView *overlay = openPopup(owner, delegate);
    checkPlacement(owner, overlay);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        checkWindow(NSWindowStyleMaskTitled | NSWindowStyleMaskFullSizeContentView);
        checkWindow(NSWindowStyleMaskBorderless);
        NSLog(@"PASS: native browser popup");
    }
    return 0;
}
