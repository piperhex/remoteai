// Capture configuration updates are asynchronous. Coalesce new requests while one is in flight.
struct CaptureFrameRate {
    private(set) var current: Int
    private var requested: Int
    private var updating: Int?

    init(_ fps: Int) { current = fps; requested = fps }

    mutating func request(_ fps: Int) { requested = fps }

    mutating func beginUpdate() -> Int? {
        guard updating == nil, requested != current else { return nil }
        updating = requested
        return updating
    }

    mutating func finishUpdate(succeeded: Bool) {
        guard let updating else { return }
        if succeeded { current = updating }
        // A refused setting must not retry forever or interrupt the working capture.
        else if requested == updating { requested = current }
        self.updating = nil
    }
}

// Owned by the serial capture queue. Only coalesce raw input surfaces. Once a reference
// frame has been submitted to VideoToolbox it must reach the decoder in order.
struct TabletFrameQueue {
    private let limit: Int
    private(set) var pending = 0
    private var newerFrame = false
    private var trailingFrames = 0

    init(hevc: Bool) {
        // Some Intel HEVC encoders wait for more than two surfaces before producing output.
        limit = hevc ? 4 : 2
    }

    mutating func submit() -> Bool {
        newerFrame = pending >= limit
        if newerFrame { return false }
        pending += 1
        return true
    }

    mutating func complete() -> Bool {
        pending -= 1
        return newerFrame
    }

    // Android hardware decoders can hold the last picture until a later access unit arrives.
    // A brief tail on the last desktop change avoids waiting for the idle heartbeat.
    mutating func changed() { trailingFrames = 2 }

    mutating func takeTrailingFrame() -> Bool {
        guard trailingFrames > 0, pending < limit, !newerFrame else { return false }
        trailingFrames -= 1
        return true
    }
}
