import QtQuick
import QtTest
import "blip" as Blip

Item {
  width: 420
  height: 660
  Component {
    id: screen
    Blip.BlipView {
      anchors.fill: parent
      surfaceOpen: true
      hostWidget: StubHost {}
      onNavigationFocusRequested: navigationKeys.forceActiveFocus()
      Keys.onPressed: function(event) {
        if (!editorActive && handleTextKey(event.text)) event.accepted = true
      }
    }
  }

  TestCase {
    name: "ReaderPaths"
    when: windowShown
    property var view
    property var host

    function init() {
      view = createTemporaryObject(screen, parent)
      host = view.hostWidget
      view.focusDefault()
      tryCompare(view.navigationKeys, "activeFocus", true)
    }

    function worker(script) {
      var processes = Array.from(view.children).concat(Array.from(host.outbox.children))
      var found = processes.find(process => process.running && process.scriptTail && process.scriptTail() === script)
      verify(found, script)
      found.automatic = false
      return found
    }

    function openSecond() {
      keyClick(Qt.Key_Down)
      keyClick(Qt.Key_Down)
      keyClick(Qt.Key_Return)
      tryCompare(view, "rendered", true)
      tryCompare(view.composeEditor, "activeFocus", true)
      compare(view.active.chat, host.threads[1].chat)
    }

    function test_clickWritePasteAndSendWithoutLeakingArgv() {
      keyClick(Qt.Key_End)
      tryVerify(function() { return view.cursorRow && view.cursorRow.height > 0 && view.cursorRow.width > 0 })
      mouseClick(view.cursorRow, view.cursorRow.width / 2, view.cursorRow.height / 2)
      tryCompare(view, "rendered", true)
      tryCompare(view.composeEditor, "activeFocus", true)
      keyClick(Qt.Key_X)
      keyClick(Qt.Key_Return, Qt.ShiftModifier)
      keyClick(Qt.Key_V, Qt.ControlModifier)
      worker("paste.ts").finish('{"kind":"text","text":"fixture payload"}')
      var text = view.composeEditor.text
      compare(text.toLowerCase(), "x\nfixture payload")
      keyClick(Qt.Key_Return)
      var send = worker("wa.ts")
      compare(send.input, text)
      compare(send.command[4], host.threads[1].chat)
      verify(!JSON.stringify(send.command).includes("fixture payload"))
      compare(view.composeEditor.text, "")
      compare(view.bubbles[2].text, text)
      verify(view.bubbles[2].pending)
      keyClick(Qt.Key_Y)
      send.finish("", 69)
      compare(view.composeEditor.text.toLowerCase(), "y")
      compare(view.bubbles[2].failed, true)
      verify(view.note.includes("not sent"))
    }

    function test_escapeAndPinSwitchRestoreDraft() {
      openSecond()
      keyClick(Qt.Key_X)
      keyClick(Qt.Key_1, Qt.ControlModifier)
      tryCompare(view, "rendered", true)
      compare(view.active.chat, host.threads[0].chat)
      compare(view.composeEditor.text, "")
      keyClick(Qt.Key_Escape)
      tryCompare(view.navigationKeys, "activeFocus", true)
      keyClick(Qt.Key_End)
      keyClick(Qt.Key_Return)
      tryCompare(view.composeEditor, "activeFocus", true)
      compare(view.composeEditor.text.toLowerCase(), "x")
      compare(view.outbox.busy, false)
    }

    function test_splitPreviewWaitsForCommit() {
      view.splitView = true
      keyClick(Qt.Key_Down)
      tryCompare(view, "rendered", true)
      verify(view.peeking)
      compare(host.reads, [])
      keyClick(Qt.Key_Right)
      tryCompare(view.composeEditor, "activeFocus", true)
      compare(host.reads.length, 1)
      compare(host.reads[0].seen, view.bubbles[1].ts)
      keyClick(Qt.Key_Left)
      tryCompare(view.navigationKeys, "activeFocus", true)
    }

    function test_quoteAndPageWithoutLosingDraft() {
      openSecond()
      keyClick(Qt.Key_PageUp, Qt.ShiftModifier)
      compare(view.bubbleCursor, 1)
      keyClick(Qt.Key_R, Qt.ControlModifier)
      var quote = "> " + view.bubbles[1].text + "\n"
      compare(view.composeEditor.text, quote)
      keyClick(Qt.Key_PageUp)
      verify(view.bubbleCursor >= 0)
      keyClick(Qt.Key_Escape)
      verify(view.inThread)
      compare(view.composeEditor.text, quote)
      compare(view.bubbleCursor, -1)
    }

    function test_offlineEnterKeepsDraftForReconnect() {
      openSecond()
      keyClick(Qt.Key_X)
      host.online = false
      keyClick(Qt.Key_Return)
      compare(view.composeEditor.text.toLowerCase(), "x")
      compare(view.pendingSends, [])
      verify(!host.outbox.busy)
      host.online = true
      keyClick(Qt.Key_Return)
      compare(worker("wa.ts").input.toLowerCase(), "x")
    }

    function test_emptyAutomationRequestCannotReportSuccess() {
      openSecond()
      verify(view.composeAndSend("   ") !== "sent-dispatch")
      verify(!host.outbox.busy)
      compare(view.composeEditor.text, "")
    }

    function test_automationRespectsExistingDraft() {
      openSecond()
      keyClick(Qt.Key_X)
      verify(view.composeAndSend("incoming request") !== "sent-dispatch")
      compare(view.composeEditor.text.toLowerCase(), "x")
      verify(!host.outbox.busy)
      keyClick(Qt.Key_Backspace)
      compare(view.composeAndSend("incoming request"), "sent-dispatch")
      compare(worker("wa.ts").input, "incoming request")
    }

    function test_automationCannotSendAttachedFile() {
      openSecond()
      view.openThread({chat: "+15551234567"})
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      verify(view.composeAndSend("incoming request") !== "sent-dispatch")
      verify(!host.outbox.busy)
      compare(view.draftLabel, "file")
      compare(view.composeEditor.text, "")
    }

    function test_pasteCaptionAndSendFile() {
      host.threads = [{chat: "+15551234567", name: "Fixture", unread: 0}]
      keyClick(Qt.Key_Down)
      keyClick(Qt.Key_Return)
      tryCompare(view.composeEditor, "activeFocus", true)
      tryCompare(view, "rendered", true)
      keyClick(Qt.Key_V, Qt.ControlModifier)
      worker("paste.ts").finish('{"kind":"file","path":"/fixture/report"}')
      compare(view.draftLabel, "report")
      keyClick(Qt.Key_C)
      keyClick(Qt.Key_Return)
      var file = worker("send-file.ts")
      compare(file.input.toLowerCase(), "c")
      compare(file.command.slice(2), ["+15551234567", "/fixture/report", "--caption-stdin"])
      file.finish('{"ok":true}')
      compare(view.draftPath, "")
      compare(view.composeEditor.text, "")
    }

    function test_hideNeedsSuccessfulExit() {
      openSecond()
      view.hideConversation(view.active.chat)
      var mute = worker("mute.ts")
      mute.finish("", 1)
      verify(view.inThread)
      compare(host.refreshCount, 0)
      view.hideConversation(view.active.chat)
      mute.finish("", 0)
      verify(!view.inThread)
      compare(host.refreshCount, 1)
    }

    function test_searchAndNewFromList() {
      keyClick(Qt.Key_Slash)
      tryCompare(view, "editorActive", true)
      keyClick(Qt.Key_D)
      compare(view.searchResults[0].chat, host.threads[1].chat)
      keyClick(Qt.Key_Return)
      tryCompare(view.composeEditor, "activeFocus", true)
      compare(view.active.chat, host.threads[1].chat)
      keyClick(Qt.Key_Escape)
      tryCompare(view.navigationKeys, "activeFocus", true)
      keyClick(Qt.Key_N)
      tryCompare(view, "editorActive", true)
      keyClick(Qt.Key_F)
      keyClick(Qt.Key_Return)
      worker("contact-search.ts").finish('{"ok":true,"results":[{"name":"Fixture","handle":"+15551234567"}]}')
      keyClick(Qt.Key_Return)
      tryCompare(view.composeEditor, "activeFocus", true)
      compare(view.active.chat, "+15551234567")
      verify(!host.outbox.busy)
    }

    function test_pastedImageAndCaptionStayOnUnsupportedBridge() {
      openSecond()
      keyClick(Qt.Key_V, Qt.ControlModifier)
      worker("paste.ts").finish('{"kind":"image","path":"/fixture/picture.png"}')
      keyClick(Qt.Key_C)
      keyClick(Qt.Key_Return)
      compare(view.draftLabel, "picture.png")
      compare(view.composeEditor.text.toLowerCase(), "c")
      verify(view.note.includes("text only"))
      verify(!host.outbox.busy)
    }

    function test_refreshAndMarkAll() {
      keyClick(Qt.Key_R)
      compare(host.refreshCount, 1)
      compare(host.markAllCount, 0)
      keyClick(Qt.Key_A)
      compare(host.markAllCount, 1)
      host.unread = 0
      keyClick(Qt.Key_A)
      compare(host.markAllCount, 1)
    }
  }
}
