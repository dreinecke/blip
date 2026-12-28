import QtQuick
import "Fixture.mjs" as Fixture
// C-009 mock Process: never spawns anything. When running flips true it
// answers canned data through the attached StdioCollector (30 ms later, so
// async semantics hold), then reports exit 0. Every request logs a marker.
Item {
  id: proc
  property var command: []
  property bool automatic: true
  property bool exitFirst: false
  property bool missing: false
  property string input: ""
  property bool running: false
  property bool stdinEnabled: false
  property string lastErr: ""
  property var stdout: null
  property var stderr: null
  property string reply: ""
  signal started()
  signal exited(int exitCode, int exitStatus)
  onAutomaticChanged: if (!automatic) respond.stop()
  function endStreams(output, error) {
    if (stdout) { stdout.text = output; stdout.streamFinished() }
    if (stderr) { stderr.text = error || ""; stderr.streamFinished() }
  }
  function reportExit(code) {
    exited(code || 0, 0)
    running = false
  }
  // Quickshell 0.3.2 ends both streams before it reports the exit.
  function finish(output, code, error) {
    respond.stop()
    if (!exitFirst) {
      endStreams(output, error)
      reportExit(code)
      return
    }
    reportExit(code)
    lateStreams.output = output
    lateStreams.error = error || ""
    lateStreams.restart()
  }
  function scriptTail() { return String((command || [])[1] || "").split("/").pop() }
  function write(data) {
    if (missing) return
    if (!running || !stdinEnabled) throw new Error("stdin is not open")
    input += String(data)
    // names the process so assertions can bind the message text to the SEND's
    // stdin, not to the spellchecker's (which also writes the compose text).
    console.error("MOCK stdin→" + scriptTail() + ": " + String(data))
  }
  onRunningChanged: {
    if (!running) return
    // Quickshell reports a program it cannot start only as no longer running.
    if (missing) {
      running = false
      return
    }
    input = ""
    started()
    var argv = command || []
    var script = String(argv[1] || "")
    var tail = script.split("/").pop()
    console.error("MOCK process " + tail + " argv=" + JSON.stringify(argv.slice(2)))
    if (tail === "thread.ts") {
      reply = Fixture.threadOutput(argv[2])
    } else {
      reply = ""
    }
    if (automatic) respond.restart()
  }
  Timer {
    id: lateStreams
    property string output: ""
    property string error: ""
    interval: 30
    onTriggered: proc.endStreams(output, error)
  }
  Timer {
    id: respond
    interval: 30
    onTriggered: proc.finish(proc.reply)
  }
}
