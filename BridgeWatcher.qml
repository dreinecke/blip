import QtQuick
import Quickshell.Io

Process {
  id: watcher
  property bool alive: false
  property int failures: 0
  signal changed()

  running: true
  onStarted: liveness.restart()
  stdout: SplitParser {
    onRead: function(line) {
      var message = String(line).trim()
      watcher.liveness.restart()
      if (message === "hb") return
      if (message === "ready") {
        watcher.alive = true
        watcher.failures = 0
        return
      }
      watcher.changed()
    }
  }
  onExited: {
    alive = false
    liveness.stop()
    failures = Math.min(failures + 1, 5)
    retry.restart()
  }

  readonly property Timer liveness: Timer {
    interval: 90000
    onTriggered: watcher.running = false
  }
  readonly property Timer retry: Timer {
    interval: 8000 * Math.pow(2, watcher.failures)
    onTriggered: watcher.running = true
  }
}
