import Foundation
import ScreenCaptureKit

@available(macOS 13.0, *)
final class DesktopCapture: NSObject, SCStreamOutput, SCStreamDelegate {
    private let queue = DispatchQueue(label: "dev.codex.switch.desktop.capture")
    private let outputQueue = DispatchQueue(label: "dev.codex.switch.desktop.output")
    private let pendingFrames = DispatchSemaphore(value: 2)
    private let options: CaptureOptions
    private var encoder: VideoEncoder?
    private var stream: SCStream?
    private var videoOnly: AnyObject?
    private var pacer = VideoFramePacer()
    private var configuration: SCStreamConfiguration?
    private var frameRate: CaptureFrameRate
    private var tablet: TabletFrameQueue?
    private var latest: CVPixelBuffer?
    private var lastFrame = DispatchTime.now()
    private var timer: DispatchSourceTimer?

    init(options: CaptureOptions) {
        self.options = options
        frameRate = CaptureFrameRate(options.fps)
        if options.tablet != nil { tablet = TabletFrameQueue(hevc: options.hevc) }
    }

    func start() async throws {
        guard CGPreflightScreenCaptureAccess() else { throw DesktopVideoError.screenPermission }
        encoder = try VideoEncoder(options: options, completed: tablet == nil ? nil : onCompletion()) {
            [weak self] frame in try self?.write(frame)
        }
        try FileHandle.standardOutput.write(contentsOf: Wire.packet(Data("CSW2".utf8)))
        if #available(macOS 14, *) {
            try await startScreenCaptureKit()
        } else {
            videoOnly = try VideoOnlyCapture(options: options, queue: queue) { [weak self] image in
                guard let self else { return }
                // Keep the last change even if it falls between two scheduled frames.
                latest = image
                tablet?.changed()
                if pacer.shouldEncode(at: DispatchTime.now().uptimeNanoseconds, fps: frameRate.current) {
                    encode(image)
                }
            }
        }
        startHeartbeat()
        startControls()
    }

    private func startScreenCaptureKit() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == options.display }) else {
            throw DesktopVideoError.unavailableDisplay
        }
        let configuration = SCStreamConfiguration()
        self.configuration = configuration
        configuration.width = options.width
        configuration.height = options.height
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: Int32(options.fps))
        configuration.queueDepth = 3
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.pixelFormat = options.pixelFormat
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        self.stream = stream
        try await stream.startCapture()
    }

    private func write(_ frame: Data) throws {
        // A blocked pipe must never grow an unbounded frame queue. Do not drop encoded reference frames:
        // backpressure the encoder instead, while capture retains at most its configured surface queue.
        pendingFrames.wait()
        let packet: Data
        do { packet = try Wire.packet(frame) } catch { pendingFrames.signal(); throw error }
        outputQueue.async { [self] in
            defer { pendingFrames.signal() }
            do { try FileHandle.standardOutput.write(contentsOf: packet) } catch { exit(1) }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int else { return }
        if [SCFrameStatus.blank, .suspended, .stopped].contains(where: { $0.rawValue == status }) {
            // A locked or unavailable desktop must not keep streaming the last unlocked screen.
            exit(1)
        }
        guard status == SCFrameStatus.complete.rawValue, let image = sample.imageBuffer else { return }
        latest = image
        tablet?.changed()
        encode(image)
    }

    private func onCompletion() -> () -> Void {
        { [weak self] in
            self?.queue.async { [weak self] in
                guard let self, tablet?.complete() == true, let latest else { return }
                encode(latest)
            }
        }
    }

    private func encode(_ image: CVPixelBuffer) {
        guard tablet?.submit() != false else { return }
        lastFrame = .now()
        let timestamp = CMTime(value: Int64(lastFrame.uptimeNanoseconds), timescale: 1_000_000_000)
        do { try encoder?.encode(image, at: timestamp) } catch { exit(1) }
    }

    private func startHeartbeat() {
        let interval = tablet == nil ? 500_000_000 : 25_000_000
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .nanoseconds(interval), repeating: .nanoseconds(interval))
        timer.setEventHandler { [weak self] in self?.heartbeat() }
        self.timer = timer
        timer.resume()
    }

    private var lastCheck = DispatchTime.now()
    private func heartbeat() {
        let now = DispatchTime.now()
        if #unavailable(macOS 14), now.uptimeNanoseconds - lastCheck.uptimeNanoseconds >= 500_000_000 {
            guard VideoOnlyCapture.desktopAvailable(options.display) else { exit(1) }
            lastCheck = now
        }
        guard let image = latest else { return }
        let idle = now.uptimeNanoseconds - lastFrame.uptimeNanoseconds
        if tablet != nil {
            guard idle >= max(25_000_000, 1_000_000_000 / UInt64(frameRate.current)) else { return }
            if tablet?.takeTrailingFrame() == true { encode(image); return }
            // Some encoders buffer the last surface until another arrives. Drain them
            // after a quiet period, also covering the first frame of a static desktop.
            if idle >= 50_000_000, let tablet, tablet.pending > 0 {
                do { try encoder?.finish() } catch { exit(1) }
            }
        }
        if idle >= 500_000_000 { encode(image) }
    }

    private func startControls() {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while let self {
                do {
                    guard let part = try FileHandle.standardInput.read(upToCount: Wire.controlBytes), !part.isEmpty
                    else { exit(0) }
                    buffer.append(part)
                    if buffer.count < Wire.controlBytes { continue }
                    guard Wire.word(buffer, at: 0) == Wire.controlMagic else { exit(1) }
                    let bitrate = Wire.word(buffer, at: 4)
                    let fps = Wire.word(buffer, at: 8)
                    buffer.removeFirst(Wire.controlBytes)
                    // Rebase Data indices after removeFirst before reading the next message.
                    buffer = Data(buffer)
                    self.queue.async { [self] in
                        do {
                            try self.encoder?.control(bitrate: bitrate, fps: fps)
                            if fps != 0 {
                                self.frameRate.request(Int(fps))
                                self.updateFrameRate()
                            }
                            if let image = self.latest { self.encode(image) }
                        } catch { exit(1) }
                    }
                } catch { exit(1) }
            }
        }
    }

    private func updateFrameRate() {
        guard let fps = frameRate.beginUpdate() else { return }
        guard let stream, let configuration else {
            frameRate.finishUpdate(succeeded: true)
            return
        }
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: Int32(fps))
        stream.updateConfiguration(configuration) { [weak self] error in
            guard let self else { return }
            self.queue.async { [self] in
                if error != nil {
                    // Keep the previous stream alive if the display cannot accept this rate.
                    fputs("desktop capture frame rate update refused\n", stderr)
                }
                self.frameRate.finishUpdate(succeeded: error == nil)
                self.updateFrameRate()
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { exit(1) }
}
