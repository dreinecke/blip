import QtQuick
import Quickshell.Io
import "SendState.mjs" as SendState

Item {
  id: outbox
  visible: false
  property var queue: []
  property var pending: []
  // Invariant: A file that did not go out waits here, outside any window, until the person sends it again or removes it.
  property var failedFiles: []
  property int revision: 0
  property int nextId: 0
  readonly property bool busy: sender.job !== null || queue.length > 0
  signal completed(var job, string error)
  signal draftSent(string chat, string text, string path)

  function enqueue(job) {
    job.localId = String(++nextId)
    if (!job.file) {
      pending = pending.concat([{ chat: job.chat, text: job.text, ts: job.stamp,
                                  localId: job.localId, matchedRows: job.matchedRows }])
      revision++
    }
    queue = queue.concat([job])
    pump()
    return job.localId
  }

  /** The files that still have to go out: on their way, in the queue, or failed and kept to be sent again. */
  function unsentFiles() {
    return [sender.job].concat(queue, failedFiles).filter(job => job && job.file).map(job => job.path)
  }

  function removeFailedFile(file) {
    failedFiles = failedFiles.filter(failed => failed.localId !== file.localId)
  }

  /** False when the file is no longer waiting: an earlier press, in any window, already sent it. */
  function sendFileAgain(file) {
    if (!failedFiles.some(failed => failed.localId === file.localId)) return false
    removeFailedFile(file)
    enqueue({file: true, chat: file.chat, command: file.command, text: file.text, path: file.path})
    return true
  }

  function reconcile(chat, remaining) {
    var before = pending.filter(send => send.chat === chat)
    if (JSON.stringify(before) === JSON.stringify(remaining)) return
    pending = pending.filter(send => send.chat !== chat).concat(remaining)
    revision++
  }

  function pump() {
    if (sender.job || sender.running || queue.length === 0) return
    var job = queue[0]
    sender.job = job
    queue = queue.slice(1)
    sender.error = job.file ? "file send failed" : ""
    sender.command = job.command
    sender.startWithInput(job.text)
  }

  InputProcess {
    id: sender
    property var job: null
    property string error: ""
    stderr: StdioCollector {
      onStreamFinished: {
        if (sender.job && !sender.job.file)
          sender.error = text.trim().split("\n").filter(line => line.trim() !== "").pop() || ""
      }
    }
    stdout: StdioCollector {
      onStreamFinished: {
        if (!sender.job || !sender.job.file) return
        try {
          var result = JSON.parse(text.trim())
          if (result.ok === true) sender.error = ""
          else if (result.online === false) sender.error = "not sent — Mac unreachable"
          else if (result.error) sender.error = String(result.error)
        } catch (parseError) { sender.error = "file send failed" }
      }
    }
    function failureReason(sent, code, status) {
      if (code === 0 && status === 0) return sent.file ? error : ""
      if (code === -1) return "Could not start sender"
      if (code === 69 || code === 255) return "not sent — Mac unreachable"
      return error || "Send failed (exit " + code + ")"
    }
    onJobFinished: function(code, status) {
      var sent = job
      if (!sent) return
      job = null
      var reason = failureReason(sent, code, status)
      if (reason && !sent.file) {
        outbox.pending = SendState.markSendFailed(outbox.pending, sent.localId, reason,
          {chat: sent.chat, localId: sent.localId, text: sent.text, ts: sent.stamp})
        outbox.revision++
      }
      if (reason && sent.file)
        outbox.failedFiles = outbox.failedFiles.concat([Object.assign({reason: reason}, sent)])
      outbox.completed(sent, reason)
      Qt.callLater(outbox.pump)
    }
  }
}
