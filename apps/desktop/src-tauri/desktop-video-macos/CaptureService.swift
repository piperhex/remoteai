import CoreGraphics
import Foundation
import Security

/// Only a matching signed Remote AI host may receive data from a separately authorized recorder.
/// Launch Services passes a socket name, never frame data, credentials or a writable output path.
enum CaptureService {
    static let identifier = "dev.codex.switch.desktop-video"
    private static let hostIdentifier = "dev.codex.switch"

    static func open(_ args: [String]) throws -> [String] {
        guard args.first == "--connect" else {
            // The regular command line helper inherits its caller's TCC responsibility. Never
            // allow Launch Services to redirect a separately authorized recorder's stdout.
            guard getppid() != 1, Bundle.main.bundleIdentifier == nil,
                  signingIdentifier() == "dev.codex.switch.desktop-video-host" else {
                throw DesktopVideoError.invalidArguments
            }
            return args
        }
        guard args.count == 2, Bundle.main.bundleIdentifier == identifier else {
            throw DesktopVideoError.invalidArguments
        }
        let descriptor = try connectToHost(args[1])
        defer { close(descriptor) }
        try authenticateHost(descriptor)
        let host = FileHandle(fileDescriptor: descriptor, closeOnDealloc: false)
        return try serve(host)
    }

    private static func serve(_ host: FileHandle) throws -> [String] {
        while let command = try host.read(upToCount: 1)?.first {
            switch command {
            case 1: // Read-only preflight. A fresh process must see any new grant after a refusal.
                let granted = CGPreflightScreenCaptureAccess()
                try host.write(contentsOf: Data([granted ? 1 : 0]))
                if !granted { exit(0) }
            case 2: // Only an explicit local request or the host's once-per-run prompt.
                try host.write(contentsOf: Data([1]))
                _ = CGRequestScreenCaptureAccess()
                exit(0)
            case 3, 4, 5: // Desktop, tablet AVC and tablet HEVC share the same five-word request.
                let granted = CGPreflightScreenCaptureAccess()
                try host.write(contentsOf: Data([granted ? 1 : 0]))
                guard granted else { exit(EX_NOPERM) }
                let options = try readOptions(host)
                guard dup2(host.fileDescriptor, STDIN_FILENO) == STDIN_FILENO,
                      dup2(host.fileDescriptor, STDOUT_FILENO) == STDOUT_FILENO else {
                    throw DesktopVideoError.invalidPacket
                }
                if command == 3 { return options }
                let codec: CaptureOptions.Tablet = command == 4 ? .avc : .hevc
                return options + [codec.rawValue]
            default: throw DesktopVideoError.invalidArguments
            }
        }
        exit(0)
    }

    private static func readOptions(_ host: FileHandle) throws -> [String] {
        let length = 5 * MemoryLayout<UInt32>.size
        var bytes = Data()
        while bytes.count < length {
            guard let part = try host.read(upToCount: length - bytes.count), !part.isEmpty else {
                throw DesktopVideoError.invalidPacket
            }
            bytes.append(part)
        }
        return stride(from: 0, to: length, by: 4).map { String(Wire.word(bytes, at: $0)) }
    }

    private static func connectToHost(_ name: String) throws -> Int32 {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let path = name.utf8CString
        guard name.hasPrefix("/tmp/remoteai-capture-"), name.hasSuffix("/host"),
              path.count <= MemoryLayout.size(ofValue: address.sun_path) else {
            throw DesktopVideoError.invalidArguments
        }
        withUnsafeMutableBytes(of: &address.sun_path) { bytes in
            path.withUnsafeBytes { bytes.copyBytes(from: $0) }
        }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw DesktopVideoError.invalidPacket }
        let length = socklen_t(address.sun_len)
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, length) }
        }
        guard result == 0 else { close(fd); throw DesktopVideoError.invalidPacket }
        return fd
    }

    private static func signingIdentifier() -> String? {
        var code: SecCode?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code else { return nil }
        return signingInfo(code)?[kSecCodeInfoIdentifier] as? String
    }

    private static func signingInfo(_ code: SecCode) -> [CFString: Any]? {
        var reference: SecStaticCode?
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard SecCodeCopyStaticCode(code, [], &reference) == errSecSuccess, let reference,
              SecCodeCopySigningInformation(reference, flags, &info) == errSecSuccess else { return nil }
        return info as? [CFString: Any]
    }

    private static func authenticateHost(_ fd: Int32) throws {
        var uid = uid_t()
        var gid = gid_t()
        var token = audit_token_t()
        var size = socklen_t(MemoryLayout.size(ofValue: token))
        guard getpeereid(fd, &uid, &gid) == 0, uid == geteuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0,
              size == MemoryLayout.size(ofValue: token) else { throw DesktopVideoError.invalidArguments }
        let attributes = [kSecGuestAttributeAudit: Data(bytes: &token, count: Int(size))] as CFDictionary
        var peer: SecCode?
        var recorder: SecCode?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &peer) == errSecSuccess, let peer,
              SecCodeCheckValidity(peer, [], nil) == errSecSuccess,
              SecCodeCopySelf([], &recorder) == errSecSuccess, let recorder,
              let host = signingInfo(peer), let service = signingInfo(recorder),
              host[kSecCodeInfoIdentifier] as? String == hostIdentifier,
              service[kSecCodeInfoIdentifier] as? String == identifier,
              let hostLeaf = (host[kSecCodeInfoCertificates] as? [SecCertificate])?.first,
              let serviceLeaf = (service[kSecCodeInfoCertificates] as? [SecCertificate])?.first,
              CFEqual(hostLeaf, serviceLeaf) else { throw DesktopVideoError.invalidArguments }
    }
}
