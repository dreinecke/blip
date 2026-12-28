import QtQuick
import Quickshell.Io

Process {
  id: process
  property bool finished: true
  property var exitReport: null
  property int openStreams: 0
  signal jobFinished(int code, int status)

  onRunningChanged: if (!running) Qt.callLater(function() {
    if (process.running || process.finished || process.exitReport) return
    process.finished = true
    process.jobFinished(-1, 1)
  })
  onExited: function(code, status) {
    exitReport = {code: code, status: status}
    settle()
  }
  readonly property Connections outputEnd: Connections {
    target: process.stdout
    ignoreUnknownSignals: true
    function onStreamFinished() { process.streamEnded() }
  }
  readonly property Connections errorEnd: Connections {
    target: process.stderr
    ignoreUnknownSignals: true
    function onStreamFinished() { process.streamEnded() }
  }

  function streamEnded() {
    openStreams--
    // The stream's own handler has to read the text before the job is over.
    Qt.callLater(settle)
  }

  // Invariant: A job is over when its exit and the end of each stream have arrived, in any order.
  function settle() {
    if (finished || !exitReport || openStreams > 0) return
    finished = true
    jobFinished(exitReport.code, exitReport.status)
  }

  // Invariant: Quickshell never says that a missing program is running, so the job begins here.
  function start() {
    finished = false
    exitReport = null
    openStreams = [stdout, stderr].filter(stream => stream && stream.streamFinished).length
    running = true
  }

  function startWithInput(payload) {
    stdinEnabled = true
    start()
    write(payload)
    stdinEnabled = false
  }
}
