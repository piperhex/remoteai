import Foundation
import VideoToolbox

func selfTest() throws {
    try framingSelfTest()
    try frameRateSelfTest()
    try videoFramePacerSelfTest()
    try encoderSelfTest()
    print("macOS desktop framing, H.264 encoding, dropped-frame recovery and live frame rate control passed")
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

private func encoderSelfTest() throws {
    let options = try CaptureOptions(arguments: ["1", "320", "240", "30", "1000000"])
    let pixelBuffer = try makeTestPixelBuffer(options)
    let lock = NSLock()
    var frames = [Data]()
    let encoder = try VideoEncoder(options: options) { frame in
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
    guard frames.count == 6, frames.allSatisfy({
        $0.count > 4 && $0.starts(with: [0, 0, 0, 1]) && $0[4] & 0x1f == 7
    }) else {
        throw DesktopVideoError.encoding
    }
}

private func makeTestPixelBuffer(_ options: CaptureOptions) throws -> CVPixelBuffer {
    var pixelBuffer: CVPixelBuffer?
    guard CVPixelBufferCreate(nil, options.width, options.height, kCVPixelFormatType_32BGRA,
        [kCVPixelBufferIOSurfacePropertiesKey: [String: Any]()] as CFDictionary, &pixelBuffer) == kCVReturnSuccess,
        let pixelBuffer else { throw DesktopVideoError.encoding }
    guard CVPixelBufferLockBaseAddress(pixelBuffer, []) == kCVReturnSuccess else {
        throw DesktopVideoError.encoding
    }
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
    if let base = CVPixelBufferGetBaseAddress(pixelBuffer) {
        memset(base, 128, CVPixelBufferGetBytesPerRow(pixelBuffer) * options.height)
    }
    return pixelBuffer
}
