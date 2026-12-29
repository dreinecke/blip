import QtQuick
import QtTest
import "blip" as Blip

Item {
  width: 420
  height: 660
  Component { id: sharedHost; StubHost {} }

  Component {
    id: screen
    Blip.BlipView {
      anchors.fill: parent
      surfaceOpen: true
      hostWidget: StubHost {}
      onNavigationFocusRequested: navigationKeys.forceActiveFocus()
    }
  }

  TestCase {
    name: "BlipView"
    when: windowShown
    property var view

    function init() {
      view = createTemporaryObject(screen, parent)
      verify(view)
      view.focusDefault()
    }

    function processFor(script) {
      var process = Array.from(view.children).concat(Array.from(view.hostWidget.outbox.children)).find(child =>
        typeof child.scriptTail === "function" && child.scriptTail() === script)
      verify(process, script)
      process.automatic = false
      return process
    }

    function test_fileCompletionCannotTakeAnotherSendOrDraft() {
      view.openThread({chat: "+15551234567"})
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      view.send()
      var file = processFor("send-file.ts")
      view.openThread(view.threads[1])
      tryCompare(view, "rendered", true)
      view.composeEditor.text = "new message"
      view.send()
      compare(view.outbox.queue.length, 1)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "new message"
      file.finish('{"ok":true}')
      compare(view.draftPath, "/fixture/file")
      compare(view.composeEditor.text, "new message")
      tryCompare(file, "input", "new message")
      var message = processFor("wa.ts")
      message.finish("", 69)
      compare(view.pendingSends[0].failed, true)
      compare(view.pendingSends[0].chat, view.active.chat)
    }

    function test_sendResultDoesNotDependOnEventOrder_data() {
      return [
        {tag: "streams first", exitFirst: false},
        {tag: "exit first", exitFirst: true}
      ]
    }

    function test_sendResultDoesNotDependOnEventOrder(order) {
      var results = []
      view.outbox.completed.connect(function(job, error) { results.push(error) })
      view.openThread({chat: "+15551234567"})
      tryCompare(view, "rendered", true)

      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      view.send()
      var file = processFor("send-file.ts")
      file.exitFirst = order.exitFirst
      file.finish('{"ok":true}')
      tryCompare(results, "length", 1)
      compare(results[0], "")
      compare(view.draftPath, "")
      compare(view.composeEditor.text, "")

      view.setDraft("/fixture/file")
      view.send()
      view.composeEditor.text = "words"
      file.finish('{"ok":false,"error":"no such file"}')
      tryCompare(results, "length", 2)
      compare(results[1], "no such file")
      compare(view.failedFiles[0].reason, "no such file")
      compare(view.composeEditor.text, "words")

      view.send()
      view.composeEditor.text = "more words"
      view.send()
      file.finish("", 1, "refused by the bridge")
      tryCompare(results, "length", 3)
      compare(results[2], "refused by the bridge")
      tryCompare(file, "input", "more words")
      file.finish("", 0)
      tryCompare(results, "length", 4)
      compare(results[3], "")
    }

    function test_threadLoadsWhenTheExitArrivesFirst() {
      view.openThread(view.threads[0])
      var process = processFor("thread.ts")
      process.exitFirst = true
      process.finish(process.reply)
      tryCompare(view, "rendered", true)
      compare(view.bubbles.length, 2)
      compare(view.note, "")
    }

    function test_nextThreadLoadWaitsForTheLastOutput() {
      view.openThread(view.threads[0])
      var process = processFor("thread.ts")
      process.exitFirst = true
      process.finish(process.reply)
      view.pushReload()
      compare(process.running, false)
      tryCompare(process, "running", true)
      tryCompare(view, "rendered", true)
    }

    function test_reattachedFileSurvivesEarlierCompletion() {
      view.openThread({chat: "+15551234567"})
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      view.send()
      var file = processFor("send-file.ts")
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      file.finish('{"ok":true}')
      compare(view.draftPath, "/fixture/file")
      compare(view.composeEditor.text, "caption")
    }

    readonly property var fileChat: ({chat: "+15551234567"})

    function sendFileWithCaption() {
      view.openThread(fileChat)
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      view.send()
      return processFor("send-file.ts")
    }

    function reopenWindow(host) {
      var old = view
      old.destroy()
      tryVerify(function() { return Array.from(parent.children).indexOf(old) < 0 })
      view = createTemporaryObject(screen, parent, {hostWidget: host})
      view.openThread(fileChat)
    }

    function test_captionOfSentFileIsNoDraftInAnotherVisit() {
      var file = sendFileWithCaption()
      view.openThread(view.threads[1])
      file.finish('{"ok":true}')
      view.openThread(fileChat)
      compare(view.composeEditor.text, "")
    }

    function test_captionIsNoDraftWhileItsFileIsSent() {
      var file = sendFileWithCaption()
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.composeEditor.text, "")
      file.finish('{"ok":true}')
      compare(view.composeEditor.text, "")
    }

    function test_captionOfSentFileIsNoDraftInReopenedWindow() {
      var host = createTemporaryObject(sharedHost, parent)
      view.hostWidget = host
      var file = sendFileWithCaption()
      reopenWindow(host)
      compare(view.composeEditor.text, "")
      file.finish('{"ok":true}')
      compare(view.composeEditor.text, "")
      reopenWindow(host)
      compare(view.composeEditor.text, "")
    }

    function itemWithText(item, text) {
      if (item.text === text && item.visible) return item
      for (var child of Array.from(item.children || [])) {
        var found = itemWithText(child, text)
        if (found) return found
      }
      return null
    }

    function pressEnter() {
      view.composeEditor.forceActiveFocus()
      keyClick(Qt.Key_Return)
    }

    readonly property var visitsWhileAFileFails: [
      {tag: "conversation open"},
      {tag: "back before it fails", leaves: true, returns: true},
      {tag: "another conversation open", leaves: true},
      {tag: "window closed", closes: true}
    ]

    function failFileDuring(visit) {
      var host = createTemporaryObject(sharedHost, parent)
      view.hostWidget = host
      var file = sendFileWithCaption()
      if (visit.leaves) view.openThread(view.threads[1])
      if (visit.returns) view.openThread(fileChat)
      if (visit.closes) view.destroy()
      file.finish('{"ok":false,"error":"refused"}')
      tryCompare(host.outbox, "busy", false)
      if (visit.closes) view = createTemporaryObject(screen, parent, {hostWidget: host})
      if (!view.inThread || view.active.chat !== fileChat.chat) view.openThread(fileChat)
      tryCompare(view, "rendered", true)
      return file
    }

    function test_enterNeverSendsAFailedFileAgain_data() { return visitsWhileAFileFails }
    function test_enterNeverSendsAFailedFileAgain(visit) {
      failFileDuring(visit)
      pressEnter()
      compare(view.outbox.busy, false)
      var arrow = itemWithText(view, "↑").parent
      mouseClick(arrow)
      compare(view.outbox.busy, false)
      compare(view.failedFiles.length, 1)
      compare(view.pendingSends, [])
      compare(arrow.armed, false)
      compare(view.composeEditor.placeholderText, "iMessage")
    }

    function pressSendAgain() {
      tryVerify(function() { return itemWithText(view, "Send again") })
      waitForRendering(view)
      mouseClick(itemWithText(view, "Send again"))
    }

    function test_failedFileStaysWithItsConversation_data() { return visitsWhileAFileFails }
    function test_failedFileStaysWithItsConversation(visit) {
      var file = failFileDuring(visit)
      view.openThread(view.threads[1])
      compare(view.failedFiles, [])
      verify(!itemWithText(view, "⚠ Not Delivered · refused"))
      view.openThread(fileChat)
      compare(view.failedFiles.length, 1)
      tryVerify(function() { return itemWithText(view, "📎 file · caption") })
      verify(itemWithText(view, "⚠ Not Delivered · refused"))
      compare(view.composeEditor.text, "")

      pressSendAgain()
      compare(view.failedFiles, [])
      compare(file.input, "caption")
      compare(file.command.slice(1, 4).map(part => part.split("/").pop()), ["send-file.ts", "+15551234567", "file"])
      file.finish('{"ok":false,"error":"refused again"}')
      tryCompare(view.failedFiles, "length", 1)
      compare(view.failedFiles[0].reason, "refused again")
      pressSendAgain()
      file.finish('{"ok":true}')
      tryCompare(view.outbox, "busy", false)
      compare(view.failedFiles, [])
    }

    function test_failedFileGoesOutOnceHoweverOftenItIsPressed() {
      var other = createTemporaryObject(screen, parent, {hostWidget: view.hostWidget})
      other.openThread(fileChat)
      var file = sendFileWithCaption()
      file.finish('{"ok":false,"error":"refused"}')
      tryCompare(view.outbox, "busy", false)
      var failed = view.failedFiles[0]
      view.sendFileAgain(failed)
      view.sendFileAgain(failed)
      other.sendFileAgain(failed)
      compare(view.outbox.queue.length, 0)
      compare(other.note, "")
      file.finish('{"ok":true}')
      tryCompare(view.outbox, "busy", false)
      compare(view.note, "")
      view.sendFileAgain(failed)
      compare(view.outbox.busy, false)
      compare(view.note, "")
    }

    function test_secondPressOfADoubleClickIsNoPress() {
      sendFileWithCaption().finish('{"ok":false,"error":"refused"}')
      tryVerify(function() { return itemWithText(view, "Send again") })
      waitForRendering(view)
      view.hostWidget.online = false
      var presses = 0
      var button = itemWithText(view, "Send again")
      button.clicked.connect(function() { presses++ })
      mouseDoubleClickSequence(button)
      compare(presses, 1)
      compare(view.failedFiles.length, 1)
    }

    function test_failedFileWaitsBesideNewerWork() {
      var file = sendFileWithCaption()
      view.composeEditor.text = "newer"
      view.setDraft("/fixture/other")
      file.finish('{"ok":false,"error":"refused"}')
      compare(view.composeEditor.text, "newer")
      compare(view.draftPath, "/fixture/other")
      tryCompare(view.outbox, "busy", false)
      view.send()
      tryCompare(file, "input", "newer")
      compare(file.command[3], "/fixture/other")
      file.finish('{"ok":false,"error":"refused"}')
      compare(view.failedFiles.map(failed => failed.text), ["caption", "newer"])
    }

    function test_failedFileCanBeSentAgainOrRemovedWithTheMouse() {
      var file = sendFileWithCaption()
      file.finish('{"ok":false,"error":"refused"}')
      tryVerify(function() { return itemWithText(view, "Send again") })
      waitForRendering(view)
      view.composeEditor.text = "unrelated"
      view.hostWidget.online = false
      mouseClick(itemWithText(view, "Send again"))
      compare(view.failedFiles.length, 1)
      verify(view.note.length > 0)
      view.hostWidget.online = true
      mouseClick(itemWithText(view, "Send again"))
      tryCompare(file, "input", "caption")
      compare(view.composeEditor.text, "unrelated")
      file.finish('{"ok":false,"error":"refused"}')
      tryVerify(function() { return itemWithText(view, "Remove") })
      waitForRendering(view)
      mouseClick(itemWithText(view, "Remove"))
      compare(view.failedFiles, [])
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.failedFiles, [])
      compare(view.composeEditor.text, "unrelated")
    }

    function test_pasteKeepsThePictureOfAFailedSend() {
      sendFileWithCaption().finish('{"ok":false,"error":"refused"}')
      view.startPaste()
      compare(processFor("paste.ts").command.slice(2), ["/fixture/file"])
    }

    function test_pasteKeepsThePicturesOnTheirWay() {
      var file = sendFileWithCaption()
      view.startPaste()
      var paste = processFor("paste.ts")
      compare(paste.command.slice(2), ["/fixture/file"])
      paste.finish('{"kind":"none"}')
      file.finish('{"ok":false,"error":"refused"}')
      tryCompare(view.outbox, "busy", false)

      view.composeEditor.text = "words"
      view.send()
      view.sendFileAgain(view.failedFiles[0])
      compare(view.outbox.queue.map(job => job.path), ["/fixture/file"])
      view.startPaste()
      compare(paste.command.slice(2), ["/fixture/file"])
    }

    function draftInTwoWindows(text, path) {
      view.openThread(fileChat)
      if (path) view.setDraft(path)
      view.composeEditor.text = text
      var other = createTemporaryObject(screen, parent, {hostWidget: view.hostWidget})
      other.openThread(fileChat)
      compare(other.composeEditor.text, text)
      compare(other.draftPath, path)
      return other
    }

    function reopen(window) {
      window.openThread(window.threads[1])
      window.openThread(fileChat)
    }

    function test_draftSentInOneWindowLeavesTheOther_data() {
      return [
        {tag: "text", text: "words", path: ""},
        {tag: "file", text: "", path: "/fixture/file"},
        {tag: "file and caption", text: "caption", path: "/fixture/file"}
      ]
    }
    function test_draftSentInOneWindowLeavesTheOther(draft) {
      var other = draftInTwoWindows(draft.text, draft.path)
      view.send()
      tryCompare(view.outbox, "busy", false)
      compare(other.composeEditor.text, "")
      compare(other.draftPath, "")
      other.send()
      compare(view.outbox.busy, false)
      reopen(other)
      compare(other.composeEditor.text, "")
      compare(other.draftPath, "")
    }

    function test_newerDraftInTheOtherWindowStays() {
      var other = draftInTwoWindows("caption", "/fixture/file")
      other.composeEditor.text = "caption and more"
      other.setDraft("/fixture/other")
      view.send()
      compare(view.composeEditor.text, "")
      compare(view.draftPath, "")
      compare(other.composeEditor.text, "caption and more")
      compare(other.draftPath, "/fixture/other")
      reopen(other)
      compare(other.composeEditor.text, "caption and more")
      compare(other.draftPath, "/fixture/other")
    }

    function test_newerDraftOfAnotherVisitStays() {
      var other = draftInTwoWindows("words", "")
      other.composeEditor.text = "words and more"
      other.openThread(other.threads[1])
      view.send()
      other.openThread(fileChat)
      compare(other.composeEditor.text, "words and more")
    }

    function test_newerDraftOfAnotherVisitOutlivesAFailedSend() {
      var other = draftInTwoWindows("words", "")
      other.composeEditor.text = "words and more"
      other.openThread(other.threads[1])
      view.send()
      processFor("--to").finish("", 1, "refused")
      tryCompare(view.outbox, "busy", false)
      compare(view.pendingSends[0].failed, true)
      other.openThread(fileChat)
      compare(other.composeEditor.text, "words and more")
    }

    function test_newerCaptionStaysWithoutTheFileThatWent() {
      var other = draftInTwoWindows("caption", "/fixture/file")
      other.composeEditor.text = "caption and more"
      view.send()
      compare(other.draftPath, "")
      reopen(other)
      compare(other.draftPath, "")
      compare(other.composeEditor.text, "caption and more")
    }

    function test_olderDraftInTheOtherWindowDoesNotComeBack() {
      var other = draftInTwoWindows("wor", "")
      view.composeEditor.text = "words"
      view.send()
      reopen(view)
      compare(view.composeEditor.text, "")
      reopen(other)
      compare(other.composeEditor.text, "")
    }

    function test_draftSentInOneConversationLeavesOthersAlone() {
      var other = createTemporaryObject(screen, parent, {hostWidget: view.hostWidget})
      other.openThread(other.threads[0])
      other.composeEditor.text = "words"
      view.openThread(fileChat)
      view.composeEditor.text = "words"
      view.send()
      compare(other.composeEditor.text, "words")
      reopen(other)
      other.openThread(other.threads[0])
      compare(other.composeEditor.text, "words")
    }

    function test_failedFileMarksItsClosedConversation_data() {
      return [{tag: "list row", pinned: false}, {tag: "pinned tile", pinned: true}]
    }
    function test_failedFileMarksItsClosedConversation(place) {
      var host = createTemporaryObject(sharedHost, parent)
      var chat = {chat: fileChat.chat, handle: fileChat.chat, name: "Sample Person", last_ts: "2026-11-12 10:00:00",
                  last_text: "Preview", unread: 0, pinned: place.pinned}
      host.threads = [chat, Object.assign({}, chat, {chat: "+15557654321", handle: "+15557654321", name: "Other Person"})]
      view.hostWidget = host
      var file = sendFileWithCaption()
      view.back()
      tryVerify(function() { return itemWithText(view, "Sample Person") && itemWithText(view, "Other Person") })
      compare(itemWithText(view, "Sample Person").font.weight === Font.Bold, false)
      file.finish('{"ok":false,"error":"refused"}')
      tryCompare(host.outbox, "busy", false)
      compare(itemWithText(view, "Sample Person").font.weight === Font.Bold, true)
      compare(itemWithText(view, "Other Person").font.weight === Font.Bold, false)
      compare(host.unread, 2)
      compare(host.threads[0].unread, 0)

      view.openThread(fileChat)
      view.back()
      compare(itemWithText(view, "Sample Person").font.weight === Font.Bold, true)
      host.outbox.removeFailedFile(host.outbox.failedFiles[0])
      compare(itemWithText(view, "Sample Person").font.weight === Font.Bold, false)
    }

    function test_unsentFileWaitsWithItsCaption_data() {
      return [{tag: "another conversation"}, {tag: "window closed", closes: true}]
    }

    function test_unsentFileWaitsWithItsCaption(visit) {
      var host = createTemporaryObject(sharedHost, parent)
      view.hostWidget = host
      view.openThread(fileChat)
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      if (visit.closes) reopenWindow(host)
      else {
        view.openThread(view.threads[1])
        compare(view.draftPath, "")
        view.openThread(fileChat)
      }
      tryCompare(view, "rendered", true)
      compare(view.composeEditor.text, "caption")
      view.send()
      var file = processFor("send-file.ts")
      compare(file.input, "caption")
      compare(file.command[3], "/fixture/file")
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.draftPath, "")
    }

    function test_unsentFileThatWasRemovedStaysAway() {
      view.openThread(fileChat)
      view.setDraft("/fixture/file")
      view.startPaste()
      compare(processFor("paste.ts").command.slice(2), ["/fixture/file"])
      view.clearDraft()
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.draftPath, "")
    }

    function test_enterTakesTheFileAndItsCaptionOutOfTheComposer() {
      var file = sendFileWithCaption()
      compare(view.draftPath, "")
      compare(view.composeEditor.text, "")
      view.send()
      compare(view.outbox.queue.length, 0)
      file.finish('{"ok":true}')
      tryCompare(view.outbox, "busy", false)
      compare(view.composeEditor.text, "")
    }

    function test_clearingTheChipDuringTheUploadDoesNotBringTheCaptionBack() {
      var file = sendFileWithCaption()
      view.clearDraft()
      file.finish('{"ok":true}')
      compare(view.composeEditor.text, "")
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.composeEditor.text, "")
    }

    function test_nextFileDoesNotTakeTheCaptionOfTheOneOnItsWay() {
      var file = sendFileWithCaption()
      view.setDraft("/fixture/other")
      file.finish('{"ok":true}')
      compare(view.draftPath, "/fixture/other")
      compare(view.composeEditor.text, "")
      view.openThread(view.threads[1])
      view.openThread(fileChat)
      compare(view.composeEditor.text, "")
    }

    function test_foldedReplyUsesIncomingBridge() {
      var alias = view.threads[0].chat
      view.openThread({chat: "+15551234567", aliases: [alias]})
      tryCompare(view, "rendered", true)
      view.bubbles[0].chat = alias
      view.composeEditor.text = "reply"
      view.send()
      var message = processFor("wa.ts")
      compare(message.command.slice(2, 5), ["send", "--to", alias])
      compare(message.input, "reply")
      compare(view.pendingSends[0].chat, view.active.chat)
    }

    function test_pasteAfterReopeningDoesNotModifyNewDraft() {
      view.openThread(view.threads[0])
      tryCompare(view, "rendered", true)
      view.startPaste()
      var paste = processFor("paste.ts")
      view.back()
      view.openThread(view.threads[0])
      view.composeEditor.text = "new"
      paste.finish('{"kind":"text","text":"old"}')
      compare(view.composeEditor.text, "new")
    }

    function test_recoveryAfterSameThreadSnapshot() {
      view.openThread(view.threads[0])
      var process = processFor("thread.ts")
      var good = process.reply
      process.finish(good)
      tryCompare(view, "rendered", true)
      var seen = view.seenTs
      view.requestThreadLoad(view.active.chat)
      process.finish("broken")
      verify(!view.rendered)
      view.requestThreadLoad(view.active.chat)
      process.finish(good)
      tryCompare(view, "rendered", true)
      compare(view.bubbles.length, 2)
      compare(view.note, "")
      compare(view.seenTs, seen)
      view.back()
      verify(!view.rendered)
      compare(view.seenTs, "")
    }

    function test_emptySnapshotCannotReadSidebar() {
      view.openThread(view.threads[0])
      processFor("thread.ts").finish('{"ok":true,"bubbles":[]}')
      compare(view.hostWidget.reads, [])
    }

    function test_partialSnapshotWaitsForBothBridgesBeforeMarkingRead() {
      view.openThread(view.threads[0])
      var process = processFor("thread.ts")
      var snapshot = JSON.parse(process.reply)
      snapshot.partial = true
      process.finish(JSON.stringify(snapshot))
      tryCompare(view, "rendered", true)
      compare(view.bubbles.length, 2)
      compare(view.seenTs, "")
      compare(view.hostWidget.reads.length, 0)
      view.pushReload()
      tryCompare(process, "running", true)
      process.finish(process.reply)
      tryCompare(view, "rendered", true)
      compare(view.hostWidget.reads.length, 1)
    }

    function test_failedPeekAndReconnect() {
      view.peeking = true
      view.showThread(view.threads[0])
      var process = processFor("thread.ts")
      process.finish('{"ok":false}')
      view.commitPeek()
      compare(view.hostWidget.reads, [])
      view.hostWidget.online = false
      view.hostWidget.online = true
      tryCompare(process, "running", true)
      process.finish(process.reply)
      tryCompare(view, "rendered", true)
      compare(view.hostWidget.reads.length, 1)
      compare(view.hostWidget.reads[0].seen, view.bubbles[1].ts)
    }

    function test_searchReplyAfterReopeningEmptyField() {
      view.searchFor("old")
      var process = processFor("search.ts")
      var payload = JSON.parse(process.input)
      compare(payload.query, "old")
      compare(payload.threads.length, view.threads.length)
      compare(payload.threads[0].chat, view.threads[0].chat)
      compare(payload.threads[0].last_text, view.threads[0].last_text)
      verify(!process.command.includes("old"))
      view.exitSearch()
      view.startSearch()
      process.finish('{"ok":true,"results":[{"chat":"old"}]}')
      compare(view.searchResults, [])
    }

    function test_contactReplyAfterReopeningEmptyField() {
      view.newChatFor("old")
      var process = processFor("contact-search.ts")
      view.exitNew()
      view.startNew()
      process.finish('{"ok":true,"results":[{"name":"old"}]}')
      compare(view.newResults, [])
    }

    function test_sendWithoutExitRecoversTextAndDrainsQueue() {
      view.openThread(view.threads[0])
      tryCompare(view, "rendered", true)
      view.composeEditor.text = "first"
      view.send()
      var process = processFor("wa.ts")
      view.composeEditor.text = "second"
      view.send()
      process.running = false
      tryCompare(view.composeEditor, "text", "first")
      tryCompare(process, "input", "second")
      compare(view.pendingSends[0].failed, true)
      compare(view.outbox.queue.length, 0)
    }

    function test_missingSenderFailsItsMessageAndNotTheQueue() {
      view.openThread(view.threads[0])
      tryCompare(view, "rendered", true)
      var sender = Array.from(view.outbox.children).find(child => typeof child.scriptTail === "function")
      sender.automatic = false
      sender.missing = true
      view.composeEditor.text = "first"
      view.send()
      tryCompare(view.outbox, "busy", false)
      compare(view.pendingSends[0].failed, true)
      compare(view.composeEditor.text, "first")
      sender.missing = false
      view.send()
      compare(sender.input, "first")
    }

    function test_missingThreadLoaderReportsFailureAndCanRetry() {
      view.openThread(view.threads[0])
      tryCompare(view, "rendered", true)
      var loader = processFor("thread.ts")
      loader.missing = true
      view.pushReload()
      tryCompare(view, "threadState", "failed")
      verify(view.note.length > 0)
      loader.missing = false
      view.pushReload()
      loader.finish(loader.reply)
      tryCompare(view, "rendered", true)
      compare(view.note, "")
    }

    function test_loadWithoutExitCanRetry() {
      view.openThread(view.threads[0])
      var process = processFor("thread.ts")
      process.running = false
      tryCompare(view, "loading", false)
      verify(!view.rendered)
      verify(view.note.length > 0)
      view.pushReload()
      verify(process.running)
      process.finish(process.reply)
      tryCompare(view, "rendered", true)
    }

    function test_duplicateSendIgnoresExistingMessage() {
      view.openThread(view.threads[0])
      tryCompare(view, "rendered", true)
      var previous = view.bubbles[1]
      previous.messageId = "delivered"
      view.composeEditor.text = previous.text
      view.send()
      compare(view.pendingSends[0].matchedRows, [JSON.stringify([previous.chat, "delivered"])])
    }

    function test_fileWithoutExitStaysAndSaysWhy() {
      view.openThread({chat: "+15551234567"})
      tryCompare(view, "rendered", true)
      view.setDraft("/fixture/file")
      view.composeEditor.text = "caption"
      view.send()
      var process = processFor("send-file.ts")
      process.running = false
      tryCompare(view, "note", "")
      compare(view.failedFiles.length, 1)
      compare(view.failedFiles[0].text, "caption")
      verify(view.failedFiles[0].reason.length > 0)
    }

    function test_shareStepHidesWrongCodeAndIgnoresStaleExit() {
      view.openShare(["https://example.com/a", "https://example.com/b"], false)
      var process = Array.from(view.children).find(child => child.outFile !== undefined)
      verify(process)
      process.automatic = false
      process.outFile = Qt.resolvedUrl("code.ppm").toString().slice(7)
      process.finish("", 0)
      verify(view.shareQr !== "")
      view.shareStep(1)
      compare(view.shareQr, "")
      view.shareStep(1)
      process.finish("", 0)
      compare(view.shareQr, "")
      tryCompare(process, "running", true)
      compare(process.input, view.shareUrl)
      process.outFile = Qt.resolvedUrl("code.ppm").toString().slice(7)
      process.finish("", 0)
      verify(view.shareQr !== "")
    }

    function test_windowRecreationKeepsQueuedSendsAndFailure() {
      var host = createTemporaryObject(sharedHost, parent)
      view.hostWidget = host
      view.openThread(view.threads[1])
      tryCompare(view, "rendered", true)
      view.composeEditor.text = "first"
      view.send()
      var message = processFor("wa.ts")
      view.composeEditor.text = "second"
      view.send()
      var old = view
      old.destroy()
      view = createTemporaryObject(screen, parent, {hostWidget: host})
      compare(view.pendingSends.length, 2)
      tryVerify(function() { return Array.from(parent.children).indexOf(old) < 0 })
      message.finish("", 0)
      tryCompare(message, "input", "second")
      message.finish("", 69)
      view.openThread(view.threads[1])
      var load = processFor("thread.ts")
      var pending = JSON.parse(load.input)
      compare(pending[1].text, "second")
      compare(pending[1].failed, true)
      compare(view.outbox.queue.length, 0)
    }

    function test_twoSurfacesUseOneSendOrder() {
      var other = createTemporaryObject(screen, parent, {hostWidget: view.hostWidget})
      view.openThread(view.threads[0])
      other.openThread(other.threads[1])
      tryCompare(view, "rendered", true)
      tryCompare(other, "rendered", true)
      view.composeEditor.text = "first"
      view.send()
      var message = processFor("wa.ts")
      other.composeEditor.text = "second"
      other.send()
      compare(view.outbox.queue.length, 1)
      message.finish("", 0)
      tryCompare(message, "input", "second")
      compare(message.command[4], other.active.chat)
      message.finish("", 69)
      compare(other.composeEditor.text, "second")
      compare(view.composeEditor.text, "")
    }

    function test_searchUpdatesOnEdit() {
      view.startSearch()
      tryCompare(view, "editorActive", true)
      keyClick(Qt.Key_D)
      compare(view.searchResults.length, 1)
      compare(view.searchResults[0].chat, view.threads[1].chat)
      keyClick(Qt.Key_Backspace)
      compare(view.searchResults.length, 0)
      compare(view.searchShowing, false)
    }

    function test_contactEditRemovesOldTargets() {
      view.startNew()
      tryCompare(view, "editorActive", true)
      view.newResults = [{name: "Old match", handle: "+15551234567"}]
      keyClick(Qt.Key_F)
      compare(view.newResults.length, 0)
      compare(view.newNote, "searching…")
    }

    function test_closedPanelDoesNotRequestPhotos() {
      var hidden = createTemporaryObject(screen, parent, {surfaceOpen: false})
      verify(hidden)
      compare(hidden.avatarBusy, false)
      compare(hidden.avatarQueue.length, 0)
      hidden.surfaceOpen = true
      tryVerify(function() { return hidden.avatarBusy || Object.keys(hidden.avatarFiles).length > 0 })
    }

    function test_listLoadsVisiblePhotosAndCanJumpToLastRow() {
      view.hostWidget.threads = Array.from({length: 300}, function(_, index) {
        return {chat: "chat" + index, name: "Fixture " + index, last_text: "Preview", unread: 0}
      })
      verify(waitForRendering(view))
      verify(view.avatarQueue.length + Object.keys(view.avatarFiles).length < 100)
      keyClick(Qt.Key_End)
      compare(view.cursor, 299)
      tryVerify(function() {
        var rowTop = view.cursorRow.mapToItem(view, 0, 0).y
        return rowTop >= 0 && rowTop < view.height
      })
      keyClick(Qt.Key_Return)
      compare(view.active.chat, "chat299")
    }

    function test_sendKeepsEarlierBubbleItems() {
      view.openThread(view.threads[1])
      tryCompare(view, "rendered", true)
      tryCompare(view.composeEditor, "activeFocus", true)
      keyClick(Qt.Key_PageUp)
      var first = view.bubbleCursorItem
      verify(first)
      keyClick(Qt.Key_Escape)
      keyClick(Qt.Key_F)
      keyClick(Qt.Key_Return)
      compare(view.bubbles.length, 3)
      view.bubbleCursor = 0
      compare(view.bubbleCursorItem, first)
    }

    function test_switchReusesEmptyRowsWithoutShowingOldText() {
      view.openThread(view.threads[1])
      tryCompare(view, "rendered", true)
      view.bubbleCursor = 0
      var first = view.bubbleCursorItem
      verify(first)
      view.openThread(view.threads[0])
      compare(view.bubbles.length, 0)
      compare(first.visible, false)
      verify(!first.modelData.text)
      tryCompare(view, "rendered", true)
      view.bubbleCursor = 0
      compare(view.bubbleCursorItem, first)
      compare(first.modelData.chat, view.active.chat)
    }

    function test_searchEscapeRestoresCursorRow() {
      keyClick(Qt.Key_Down)
      keyClick(Qt.Key_Down)
      var chat = view.cursorRow.modelData.chat
      view.startSearch()
      tryCompare(view, "editorActive", true)
      keyClick(Qt.Key_F)
      keyClick(Qt.Key_Escape)
      tryVerify(function() { return view.cursorRow && view.cursorRow.modelData.chat === chat })
    }

    function test_resetClosesContactDetails() {
      var review = Array.from(view.children).find(child => typeof child.review === "function")
      verify(review)
      review.opened = true
      review.selectedCard = {handle: "+15551234567", token: "fixture", name: "Fixture"}
      view.resetToList()
      compare(review.selectedCard, null)
      review.review(view.threads[1])
      verify(review.opened)
      compare(review.selectedCard, null)
    }
  }
}
