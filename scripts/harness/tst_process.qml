import QtQuick
import QtTest

TestCase {
  name: "BridgeProcesses"
  when: windowShown

  function instance(name) {
    var component = Qt.createComponent("blip/" + name + ".qml")
    compare(component.status, Component.Ready, component.errorString())
    var process = createTemporaryObject(component, this, {command: ["fixture"], automatic: false})
    verify(process)
    return process
  }

  function test_inputUsesStdinAndClosesIt() {
    var process = instance("InputProcess")
    process.startWithInput("fixture payload")
    compare(process.input, "fixture payload")
    compare(process.command, ["fixture"])
    compare(process.stdinEnabled, false)
  }

  function test_watchRestartCatchesChangesMissedWhileOffline() {
    var watcher = instance("BridgeWatcher")
    var changes = 0
    watcher.changed.connect(function() { changes++ })
    watcher.stdout.read("ready")
    watcher.running = false
    watcher.exited(69, 0)
    watcher.running = true
    watcher.stdout.read("ready")
    watcher.stdout.read("ready")
    compare(changes, 1)
  }

  function test_watchStartFailureWithoutExitCanRetry() {
    var watcher = instance("BridgeWatcher")
    watcher.running = false
    tryCompare(watcher.retry, "running", true)
    compare(watcher.failures, 1)
  }

  function test_watchersRespondIndependently() {
    var first = instance("BridgeWatcher")
    var second = instance("BridgeWatcher")
    var changes = 0
    first.changed.connect(function() { changes++ })
    first.stdout.read("ready")
    second.stdout.read("ready")
    first.stdout.read("hb")
    compare(changes, 0)
    first.stdout.read("changed")
    compare(changes, 1)
    first.exited(69, 0)
    verify(!first.alive)
    verify(second.alive)
    compare(first.failures, 1)
    compare(second.failures, 0)
    first.stdout.read("ready")
    compare(first.failures, 0)
    verify(first.alive)
  }
}
