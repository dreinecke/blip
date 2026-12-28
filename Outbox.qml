import QtQuick
import Quickshell.Io
import "SendState.mjs" as SendState

Item {
  id: outbox
  visible: false
  property var queue: []
  property var pending: []
  property int revision: 0
  property int nextId: 0
  readonly property bool busy: sender.job !== null || queue.length > 0
  signal completed(var job, string error)

  function enqueue(job) {
    if (!job.file) {
      job.localId = String(++nextId)
      pending = pending.concat([{ chat: job.chat, text: job.text, ts: job.stamp,
                                  localId: job.localId, matchedRows: job.matchedRows }])
      revision++
    }
    queue = queue.concat([job])
    pump()
    return job.localId
  }

  function reconcile(chat, remaining) {
    var before = pending.filter(p => p.chat === chat)
    if (JSON.stringify(before) === JSON.stringify(remaining)) return
    pending = pending.filter(p => p.chat !== chat).concat(remaining)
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
        } catch (e) { sender.error = "file send failed" }
      }
    }
    onJobFinished: function(code, status) {
      var sent = job
      if (!sent) return
      job = null
      var reason = sent.file ? error : ""
      if (code !== 0 || status !== 0) {
        if (code === -1) reason = "Could not start sender"
        else if (code === 69 || code === 255) reason = "not sent — Mac unreachable"
        else reason = error || "Send failed (exit " + code + ")"
      }
      if (reason && !sent.file) {
        outbox.pending = SendState.markSendFailed(outbox.pending, sent.localId, reason,
          {chat: sent.chat, localId: sent.localId, text: sent.text, ts: sent.stamp})
        outbox.revision++
      }
      outbox.completed(sent, reason)
      Qt.callLater(outbox.pump)
    }
  }
}
