import Quickshell.Io

Process {
  function startWithInput(payload) {
    stdinEnabled = true
    running = true
    write(payload)
    stdinEnabled = false
  }
}
