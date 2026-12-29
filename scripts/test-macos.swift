import AppKit

// Use the executable from the mounted image's copy, not an existing installation.
let executable = URL(fileURLWithPath: CommandLine.arguments[1])
let process = Process()
process.executableURL = executable
process.currentDirectoryURL = FileManager.default.temporaryDirectory
try process.run()

func started() -> Bool {
    let deadline = Date().addingTimeInterval(40)
    while process.isRunning && Date() < deadline {
        if let app = NSRunningApplication(processIdentifier: process.processIdentifier),
           app.bundleIdentifier == "io.github.ywenhao.rocketchatnsh",
           app.isFinishedLaunching {
            RunLoop.current.run(until: Date().addingTimeInterval(2))
            return process.isRunning && !app.isTerminated
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return false
}

let ok = started()
if process.isRunning {
    process.terminate()
    Thread.sleep(forTimeInterval: 1)
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
}
process.waitUntilExit()
if !ok {
    print("The packaged app did not finish launching")
    exit(1)
}
print("The packaged app finished launching")
