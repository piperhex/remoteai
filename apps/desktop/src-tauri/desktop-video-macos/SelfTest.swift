import Foundation
import VideoToolbox

func selfTest() throws {
    try tabletOptionsTest()
    try tabletQueueTest()
    try framingSelfTest()
    try frameRateSelfTest()
    try videoFramePacerSelfTest()
    try encoderSelfTest(tablet: nil)
    try encoderSelfTest(tablet: .avc)
    do {
        try encoderSelfTest(tablet: .hevc)
        print("Hardware HEVC encoding and parameter sets passed")
    } catch DesktopVideoError.unavailableHEVC {
        print("No hardware HEVC encoder available. H.264 fallback enabled.")
    }
    print("macOS desktop framing, H.264 encoding, dropped-frame recovery and live frame rate control passed")
}

private func tabletOptionsTest() throws {
    let desktop = try CaptureOptions(arguments: ["1", "2560", "16384", "144", "32000000"])
    guard desktop.tablet == nil, desktop.pixelFormat == kCVPixelFormatType_32BGRA else {
        throw DesktopVideoError.encoding
    }
    for size in [["3200", "2136"], ["2136", "3200"], ["4096", "2304"]] {
        let args = ["1"] + size + ["144", "64000000", "--tablet-avc"]
        let tablet = try CaptureOptions(arguments: args)
        guard tablet.tablet == .avc, tablet.pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        else { throw DesktopVideoError.encoding }
    }
    for invalid in [["4096", "2306", "60", "3000000", "--tablet-avc"],
                    ["4098", "320", "60", "1000000", "--tablet-hevc"],
                    ["3200", "2136", "145", "32000000", "--tablet-avc"],
                    ["3200", "2136", "120", "64000001", "--tablet-hevc"],
                    ["3200", "2136", "60", "1000000"], ["1920", "1080", "60", "64000000"],
                    ["3200", "2136", "60", "64000000", "--invalid"]] {
        do {
            _ = try CaptureOptions(arguments: ["1"] + invalid)
            throw DesktopVideoError.encoding
        } catch DesktopVideoError.invalidArguments {}
    }
}

private func tabletQueueTest() throws {
    for hevc in [false, true] {
        var queue = TabletFrameQueue(hevc: hevc)
        let limit = hevc ? 4 : 2
        for _ in 0..<limit where !queue.submit() { throw DesktopVideoError.encoding }
        queue.changed()
        guard !queue.takeTrailingFrame() else { throw DesktopVideoError.encoding }
        for _ in 0..<120 where queue.submit() { throw DesktopVideoError.encoding }
        guard queue.pending == limit, queue.complete(), queue.submit() else { throw DesktopVideoError.encoding }
        for _ in 0..<limit where queue.complete() { throw DesktopVideoError.encoding }
        guard queue.pending == 0, queue.takeTrailingFrame(), queue.takeTrailingFrame(),
              !queue.takeTrailingFrame() else { throw DesktopVideoError.encoding }
    }
}

private func videoFramePacerSelfTest() throws {
    var pacer = VideoFramePacer()
    let accepted = (0..<60).filter { pacer.shouldEncode(at: UInt64($0) * 1_000_000_000 / 60, fps: 30) }
    guard accepted.count == 30,
          pacer.shouldEncode(at: 990_000_000, fps: 60),
          !pacer.shouldEncode(at: 991_000_000, fps: 60),
          pacer.shouldEncode(at: 5_000_000_000, fps: 60),
          !pacer.shouldEncode(at: 5_000_010_000, fps: 60) else { throw DesktopVideoError.encoding }
}

private func frameRateSelfTest() throws {
    var rate = CaptureFrameRate(30)
    guard rate.beginUpdate() == nil else { throw DesktopVideoError.encoding }
    rate.request(90)
    guard rate.beginUpdate() == 90 else { throw DesktopVideoError.encoding }
    rate.request(144)
    guard rate.beginUpdate() == nil else { throw DesktopVideoError.encoding }
    rate.finishUpdate(succeeded: true)
    guard rate.current == 90, rate.beginUpdate() == 144 else { throw DesktopVideoError.encoding }
    rate.finishUpdate(succeeded: false)
    guard rate.current == 90, rate.beginUpdate() == nil else { throw DesktopVideoError.encoding }
    rate.request(60)
    guard rate.beginUpdate() == 60 else { throw DesktopVideoError.encoding }
    rate.request(30)
    rate.finishUpdate(succeeded: false)
    guard rate.current == 90, rate.beginUpdate() == 30 else { throw DesktopVideoError.encoding }
    rate.finishUpdate(succeeded: true)
    guard rate.current == 30, rate.beginUpdate() == nil else { throw DesktopVideoError.encoding }
}

private func framingSelfTest() throws {
    let payload = Data([0, 0, 0, 2, 0x65, 7, 0, 0, 0, 1, 9])
    let expected = Data([0, 0, 0, 1, 0x65, 7, 0, 0, 0, 1, 9])
    guard try Wire.annexB(payload, lengthBytes: 4) == expected,
          Wire.word(try Wire.packet(Data([9])), at: 0) == 1 else { throw DesktopVideoError.invalidPacket }
    for invalid in [Data([0, 0, 0]), Data([0, 0, 0, 2, 9]), Data([0, 0, 0, 0])] {
        do {
            _ = try Wire.annexB(invalid, lengthBytes: 4)
            throw DesktopVideoError.encoding
        } catch DesktopVideoError.invalidPacket { /* Expected malformed data rejection. */ }
    }
}

private func encoderSelfTest(tablet: CaptureOptions.Tablet?) throws {
    var args = ["1", "640", "480", "30", "1000000"]
    if let tablet { args.append(tablet.rawValue) }
    let options = try CaptureOptions(arguments: args)
    let hevc = options.hevc
    let pixelBuffer = try makeTestPixelBuffer(options)
    let lock = NSLock()
    var frames = [Data]()
    var completions = 0
    let encoder = try VideoEncoder(options: options, completed: {
        lock.lock()
        completions += 1
        lock.unlock()
    }) { frame in
        lock.lock()
        defer { lock.unlock() }
        frames.append(frame)
    }
    try encoder.encode(pixelBuffer, at: CMTime(value: 0, timescale: 30))
    try encoder.finish()
    // Use the real callback: a successful drop with a nil sample must leave this encoder usable.
    VideoEncoder.outputCallback(Unmanaged.passUnretained(encoder).toOpaque(), nil, noErr,
        [.asynchronous, .frameDropped], nil)
    try encoder.control(bitrate: 2_000_000, fps: 30)
    try encoder.encode(pixelBuffer, at: CMTime(value: 1, timescale: 30))
    try encoder.finish()
    for (index, fps) in [UInt32(60), 90, 144, 30].enumerated() {
        try encoder.control(bitrate: 2_000_000, fps: fps)
        try encoder.encode(pixelBuffer, at: CMTime(value: Int64(index + 2), timescale: 30))
        try encoder.finish()
    }
    lock.lock()
    defer { lock.unlock() }
    guard frames.count == 6, completions == 7, frames.allSatisfy({
        $0.count > 4 && $0.starts(with: [0, 0, 0, 1]) && (hevc ? ($0[4] >> 1) & 0x3f == 32 : $0[4] & 0x1f == 7)
    }) else {
        throw DesktopVideoError.encoding
    }
}

private func makeTestPixelBuffer(_ options: CaptureOptions) throws -> CVPixelBuffer {
    var pixelBuffer: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, options.width, options.height, options.pixelFormat,
        [kCVPixelBufferIOSurfacePropertiesKey: [String: Any]()] as CFDictionary, &pixelBuffer) == kCVReturnSuccess,
        let pixelBuffer else { throw DesktopVideoError.encoding }
    guard CVPixelBufferLockBaseAddress(pixelBuffer, []) == kCVReturnSuccess else {
        throw DesktopVideoError.encoding
    }
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
    if CVPixelBufferIsPlanar(pixelBuffer) {
        for plane in 0..<CVPixelBufferGetPlaneCount(pixelBuffer) {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(pixelBuffer, plane) else {
                throw DesktopVideoError.encoding
            }
            let stride = CVPixelBufferGetBytesPerRowOfPlane(pixelBuffer, plane)
            memset(base, 128, stride * CVPixelBufferGetHeightOfPlane(pixelBuffer, plane))
        }
    } else if let base = CVPixelBufferGetBaseAddress(pixelBuffer) {
        memset(base, 128, CVPixelBufferGetBytesPerRow(pixelBuffer) * options.height)
    }
    return pixelBuffer
}
