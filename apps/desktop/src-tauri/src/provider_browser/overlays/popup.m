#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>
#import <WebKit/WebKit.h>
#import <objc/runtime.h>

// Matches the validated repr(C) Bounds and Region. AppKit uses points, including on Retina.
typedef struct { double x, y, width, height; } BrowserRegion;

// Tauri's titled window has a full-size content view. WebKit's CSS viewport starts below
// the title bar, while a child WKWebView's frame is relative to the entire content view.
static NSRect browserViewport(NSView *parent) {
    return [parent convertRect:parent.window.contentLayoutRect fromView:nil];
}

void set_browser_content_bounds(WKWebView *page, BrowserRegion bounds) {
    NSView *parent = page.superview;
    if (!parent.window) return;
    NSRect viewport = browserViewport(parent);
    CGFloat top = parent.isFlipped ? NSMinY(viewport) + bounds.y : NSMaxY(viewport) - bounds.y - bounds.height;
    page.frame = NSMakeRect(NSMinX(viewport) + bounds.x, top, bounds.width, bounds.height);
}

static NSRect popupFrame(WKWebView *owner) {
    return NSIntersectionRect(owner.frame, browserViewport(owner.superview));
}

// On macOS 13 WebKit serializes the fragment separator in an about:blank request as %23.
static BOOL matchesTicket(NSString *ticket, NSURL *url) {
    return [ticket isEqualToString:url.absoluteString]
        || [[ticket stringByReplacingOccurrencesOfString:@"#" withString:@"%23"] isEqualToString:url.absoluteString];
}

// A window opened by the app must keep WebKit's opener, without the app's scripts or IPC handlers.
void isolate_browser_popup(WKWebViewConfiguration *config) {
    config.userContentController = [WKUserContentController new];
}

@interface RAOverlayView : NSView <WKUIDelegate, WKNavigationDelegate>
@property(nonatomic, weak) WKWebView *owner;
@property(nonatomic, strong) WKWebView *popup;
@property(nonatomic, copy) NSString *ticket;
@property(nonatomic, weak) NSView *previousFocus;
@property(nonatomic, copy) NSArray<NSValue *> *regions;
@property(nonatomic, strong) id monitor;
- (void)place:(NSArray<NSValue *> *)regions;
- (void)bringToFront;
- (void)close;
@end

@implementation RAOverlayView

- (BOOL)isFlipped { return YES; }

- (NSView *)hitTest:(NSPoint)point {
    NSPoint local = [self convertPoint:point fromView:self.superview];
    for (NSValue *region in self.regions) {
        if (NSPointInRect(local, region.rectValue)) return [super hitTest:point];
    }
    return nil;
}

- (void)webView:(WKWebView *)view decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    BOOL blank = [action.request.URL.absoluteString isEqualToString:@"about:blank"]
        || matchesTicket(self.ticket, action.request.URL);
    decide(blank && action.targetFrame.isMainFrame ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webViewDidClose:(WKWebView *)view {
    [self close];
}

- (void)close {
    [self place:@[]];
    [self removeFromSuperview];
}

- (void)dealloc {
    if (_monitor) [NSEvent removeMonitor:_monitor];
}

- (BOOL)ownsView:(NSView *)view {
    return [view isDescendantOf:self] || [view isDescendantOf:self.owner];
}

// A page is a sibling WKWebView. Its clicks don't reach React, and must still reach the page itself.
- (void)watchPage {
    if (self.monitor) return;
    __weak RAOverlayView *weakSelf = self;
    NSEventMask mask = NSEventMaskLeftMouseDown | NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown
        | NSEventMaskKeyDown;
    self.monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent *(NSEvent *event) {
        RAOverlayView *overlay = weakSelf;
        if (!overlay.window || event.window != overlay.window) return event;
        if (event.type == NSEventTypeKeyDown) {
            if (event.keyCode != kVK_Escape) return event;
            id responder = event.window.firstResponder;
            // Let the address field restore the typed query and dialogs handle their own Escape.
            if ([responder isKindOfClass:NSView.class] && [overlay ownsView:(NSView *)responder]) return event;
            if ([responder respondsToSelector:@selector(hasMarkedText)] && [responder hasMarkedText]) return event;
        } else {
            NSView *content = event.window.contentView;
            NSPoint point = [content.superview convertPoint:event.locationInWindow fromView:nil];
            NSView *hit = [content hitTest:point];
            if ([overlay ownsView:hit]) return event;
        }
        [overlay.owner evaluateJavaScript:@"window.dispatchEvent(new Event('browser-overlay-dismiss'))"
            completionHandler:nil];
        return event;
    }];
}

- (void)bringToFront {
    NSView *parent = self.owner.superview;
    if (parent && parent.subviews.lastObject != self) {
        [parent addSubview:self positioned:NSWindowAbove relativeTo:nil];
    }
}

- (void)place:(NSArray<NSValue *> *)regions {
    self.regions = regions;
    if (!regions.count) {
        if (self.monitor) [NSEvent removeMonitor:self.monitor];
        self.monitor = nil;
        NSResponder *current = self.window.firstResponder;
        if ([current isKindOfClass:NSView.class] && [(NSView *)current isDescendantOf:self]) {
            NSView *previous = self.previousFocus;
            [self.window makeFirstResponder:previous.window == self.window ? previous : self.owner];
        }
        self.previousFocus = nil;
        self.hidden = YES;
        return;
    }
    self.frame = popupFrame(self.owner);
    [self bringToFront];
    NSResponder *current = self.window.firstResponder;
    if (self.hidden && [current isKindOfClass:NSView.class]) self.previousFocus = (NSView *)current;
    self.hidden = NO;
    [self watchPage];
}
@end

void raise_browser_overlay_above(WKWebView *page) {
    for (NSView *view in page.superview.subviews) {
        if ([view isKindOfClass:RAOverlayView.class] && !view.hidden) {
            [(RAOverlayView *)view bringToFront];
            return;
        }
    }
}

// Intercept only the owner's single-use ticket. Wry keeps handling all its other UI delegate methods,
// including detached tabs, display windows and file selection.
@interface RAOverlayHost : NSObject <WKUIDelegate>
@property(nonatomic, weak) id<WKUIDelegate> original;
@property(nonatomic, copy) NSString *ticket;
@property(nonatomic, weak) RAOverlayView *overlay;
@end

@implementation RAOverlayHost
- (BOOL)respondsToSelector:(SEL)selector {
    return [super respondsToSelector:selector] || [self.original respondsToSelector:selector];
}

- (id)forwardingTargetForSelector:(SEL)selector {
    return [self.original respondsToSelector:selector] ? self.original : [super forwardingTargetForSelector:selector];
}

- (WKWebView *)webView:(WKWebView *)owner createWebViewWithConfiguration:(WKWebViewConfiguration *)config
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    if (!matchesTicket(self.ticket, action.request.URL)) {
        if (![self.original respondsToSelector:_cmd]) return nil;
        return [self.original webView:owner createWebViewWithConfiguration:config
            forNavigationAction:action windowFeatures:features];
    }
    if (!action.sourceFrame.isMainFrame || action.targetFrame || !owner.superview) return nil;
    [self.overlay close];
    RAOverlayView *overlay = [[RAOverlayView alloc] initWithFrame:popupFrame(owner)];
    overlay.ticket = self.ticket;
    self.ticket = nil;
    overlay.owner = owner;
    overlay.hidden = YES;
    overlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    isolate_browser_popup(config);
    [config setValue:@NO forKey:@"drawsBackground"];
    WKWebView *popup = [[WKWebView alloc] initWithFrame:overlay.bounds configuration:config];
    popup.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    popup.UIDelegate = overlay;
    popup.navigationDelegate = overlay;
    overlay.popup = popup;
    [overlay addSubview:popup];
    [owner.superview addSubview:overlay];
    self.overlay = overlay;
    return popup;
}
@end

static char hostKey;

bool prepare_browser_overlay(WKWebView *owner, const char *ticket) {
    if (!owner.window || !owner.superview) return false;
    RAOverlayHost *host = objc_getAssociatedObject(owner, &hostKey);
    if (!host) {
        host = [RAOverlayHost new];
        host.original = owner.UIDelegate;
        objc_setAssociatedObject(owner, &hostKey, host, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
        owner.UIDelegate = host;
    }
    host.ticket = [NSString stringWithUTF8String:ticket];
    return true;
}

bool place_browser_overlay(WKWebView *owner, const BrowserRegion *regions, size_t count) {
    RAOverlayHost *host = objc_getAssociatedObject(owner, &hostKey);
    if (!host.overlay) return !count;
    NSMutableArray *rects = [NSMutableArray arrayWithCapacity:count];
    for (size_t i = 0; i < count; ++i) {
        BrowserRegion r = regions[i];
        [rects addObject:[NSValue valueWithRect:NSMakeRect(r.x, r.y, r.width, r.height)]];
    }
    [host.overlay place:rects];
    return true;
}

bool focus_browser_overlay(WKWebView *owner) {
    RAOverlayHost *host = objc_getAssociatedObject(owner, &hostKey);
    RAOverlayView *overlay = host.overlay;
    if (overlay && !overlay.hidden && owner.window.isKeyWindow) {
        [owner.window makeFirstResponder:overlay.popup];
    }
    return true;
}
