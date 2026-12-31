import Foundation

@main
struct DesktopVideo {
    static func main() async {
        do {
            if Array(CommandLine.arguments.dropFirst()) == ["--self-test"] {
                try selfTest()
                return
            }
            guard #available(macOS 13.0, *) else { exit(1) }
            let args = try CaptureService.open(Array(CommandLine.arguments.dropFirst()))
            let options = try CaptureOptions(arguments: args)
            let capture = DesktopCapture(options: options)
            // Launch Services owns an independent recorder. A stuck SCStream initializer cannot
            // observe socket EOF until it returns, so bound its lifetime even if the host exits.
            let deadline = DispatchWorkItem { exit(1) }
            DispatchQueue.global().asyncAfter(deadline: .now() + .seconds(12), execute: deadline)
            try await capture.start()
            deadline.cancel()
            // The stream callbacks and stdin EOF control lifetime; retain capture throughout.
            while true {
                try await Task.sleep(nanoseconds: 60_000_000_000)
                withExtendedLifetime(capture) {}
            }
        } catch DesktopVideoError.screenPermission {
            exit(EX_NOPERM)
        } catch {
            // Keep stdout binary and avoid exposing system details through the remote session.
            exit(1)
        }
    }
}
