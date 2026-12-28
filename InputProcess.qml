import Quickshell.Io

Process {
  id: process
  property bool finished: true
  signal jobFinished(int code, int status)
  onRunningChanged: {
    if (running) finished = false
    else Qt.callLater(function() {
      if (process.running || process.finished) return
      process.finished = true
      process.jobFinished(-1, 1)
    })
  }
  onExited: function(code, status) {
    finished = true
    jobFinished(code, status)
  }

  function startWithInput(payload) {
    stdinEnabled = true
    running = true
    write(payload)
    stdinEnabled = false
  }
}
