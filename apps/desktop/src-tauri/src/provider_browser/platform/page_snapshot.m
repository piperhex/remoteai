#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

typedef void (*SnapshotReply)(void *, const uint8_t *, size_t);

void capture_browser_viewport(WKWebView *view, void *context, SnapshotReply reply) {
    [view takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
        CGImageRef bitmap = error ? NULL : [image CGImageForProposedRect:NULL context:nil hints:nil];
        if (!bitmap) {
            reply(context, NULL, 0);
            return;
        }
        CGImageRetain(bitmap);
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            NSBitmapImageRep *representation = [[NSBitmapImageRep alloc] initWithCGImage:bitmap];
            CGImageRelease(bitmap);
            NSData *jpeg = [representation representationUsingType:NSBitmapImageFileTypeJPEG
                properties:@{NSImageCompressionFactor: @0.7}];
            reply(context, jpeg.bytes, jpeg.length);
        });
    }];
}
