import CoreGraphics
import CoreVideo
import Foundation

// Ventura can block in CoreAudio even when SCStreamConfiguration.capturesAudio is false.
// Sonoma and newer must stay on ScreenCaptureKit to avoid legacy capture consent alerts.
@available(macOS, introduced: 13, obsoleted: 14)
final class VideoOnlyCapture {
    private let stream: CGDisplayStream

    init(options: CaptureOptions, queue: DispatchQueue, receive: @escaping (CVPixelBuffer) -> Void) throws {
        let properties: [CFString: Any] = [
            CGDisplayStream.showCursor: false,
            CGDisplayStream.queueDepth: 3
        ]
        // On Ventura, querying display status before the first display lookup can deadlock SkyLight.
        guard CGMainDisplayID() != kCGNullDirectDisplay,
              Self.desktopAvailable(options.display),
              let stream = CGDisplayStream(dispatchQueueDisplay: options.display,
                outputWidth: options.width, outputHeight: options.height,
                pixelFormat: Int32(kCVPixelFormatType_32BGRA), properties: properties as CFDictionary,
                queue: queue, handler: { status, _, surface, _ in
                    switch status {
                    case .frameIdle: return
                    case .frameComplete:
                        guard let surface else { exit(1) }
                        var buffer: Unmanaged<CVPixelBuffer>?
                        // The CoreVideo wrapper retains the surface and its use count through async encoding.
                        guard CVPixelBufferCreateWithIOSurface(nil, surface, nil, &buffer) == kCVReturnSuccess,
                              let buffer else { exit(1) }
                        receive(buffer.takeRetainedValue())
                    case .frameBlank, .stopped: exit(1)
                    @unknown default: exit(1)
                    }
                }), stream.start() == .success else { throw DesktopVideoError.unavailableDisplay }
        self.stream = stream
    }

    static func desktopAvailable(_ display: CGDirectDisplayID) -> Bool {
        guard CGDisplayIsActive(display) != 0, CGDisplayIsAsleep(display) == 0,
              let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return session[kCGSessionOnConsoleKey] as? Bool == true
            && session["CGSSessionScreenIsLocked"] as? Bool != true
    }
}

// CGDisplayStream's frame interval is immutable. Pace submissions instead of recreating the
// stream for each live adjustment. Carry the fractional remainder across display refreshes.
struct VideoFramePacer {
    private var next: UInt64 = 0
    private var interval: UInt64 = 0

    mutating func shouldEncode(at now: UInt64, fps: Int) -> Bool {
        let target = 1_000_000_000 / UInt64(fps)
        if target != interval {
            interval = target
            next = now
        }
        guard now >= next else { return false }
        next = (now - next >= interval ? now : next) + interval
        return true
    }
}
