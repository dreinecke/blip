import QtQuick
import QtQuick.Controls
import QtTest
import "blip" as Blip

Item {
  width: 420
  height: 660
  Component {
    id: appWindow
    Window {
      width: 1040
      height: 720
      visible: true
    }
  }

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

    function history(chat, count = 80) {
      return Array.from({length: count}, (_, index) => ({
        chat: chat, text: "Message " + index, from_me: index % 2 === 0,
        ts: "2026-11-14 08:" + String(Math.floor(index / 60)).padStart(2, "0")
          + ":" + String(index % 60).padStart(2, "0"),
        day: index % 12 === 0 ? "Monday" : "",
        groupStart: true, groupEnd: true, time: "8:00 AM"
      }))
    }

    function finishHistory(rows, partial = false) {
      worker("thread.ts").finish(JSON.stringify({ok: true, bubbles: rows, partial: partial}))
    }

    function visibleRows(row) {
      return Array.from(row.parent.children).filter(item => item.visible && item.modelData && item.modelData.text)
    }

    function messageEditor(item) {
      if (item.selectByMouse && item.readOnly) return item
      for (var child of item.children) {
        var editor = messageEditor(child)
        if (editor) return editor
      }
      return null
    }

    function test_firstFrameContainsNewestMessagesBeforeOlderRows() {
      keyClick(Qt.Key_Down)
      keyClick(Qt.Key_Return)
      var rows = history(view.active.chat)
      rows[79].pending = true
      finishHistory(rows)
      compare(view.bubbles.length, 80)
      view.bubbleCursor = 79
      var newest = view.bubbleCursorItem
      verify(newest && newest.visible)
      compare(newest.modelData.text, rows[79].text)
      verify(visibleRows(newest).length < 80)
      compare(host.reads, [])
      compare(view.seenTs, "")
      var firstFrame = []
      view.renderedChanged.connect(function() {
        if (view.rendered) firstFrame = visibleRows(newest)
      })
      tryCompare(view, "rendered", true)
      verify(firstFrame.length > 0 && firstFrame.length < rows.length)
      compare(firstFrame[firstFrame.length - 1], newest)
      compare(host.reads, [{chat: view.active.chat, seen: rows[78].ts}])
      var viewport = newest.parent.parent.parent
      var bottom = newest.mapToItem(viewport, 0, newest.height).y
      fuzzyCompare(bottom, viewport.height, 1)
      tryVerify(() => visibleRows(newest).length === 80 && newest.y > 0)
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, bottom, 1)
      compare(visibleRows(newest).map(row => row.modelData.text), rows.map(row => row.text))
    }

    function test_loadingFrameCannotStartHistory() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      finishHistory(rows)
      verify(view.firstBubble > 0)
      view.Window.window.frameSwapped()
      verify(!view.rendered)
      compare(view.seenTs, "")
      compare(host.reads, [])
      tryCompare(view, "rendered", true)
      compare(host.reads, [{chat: view.active.chat, seen: rows[79].ts}])
      tryCompare(view, "firstBubble", 0)
    }

    function test_previousFrameCannotMarkReplacementRead() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat, 3)
      finishHistory(rows.slice(0, 2), true)
      tryCompare(view, "rendered", true)
      view.requestThreadLoad(view.active.chat)
      finishHistory(rows.slice(1))
      verify(view.readBoundaryVisible(rows[2].ts))
      view.Window.window.frameSwapped()
      compare(host.reads, [])
      compare(view.seenTs, "")
      verify(!view.rendered)
      tryCompare(view, "rendered", true)
      compare(host.reads, [{chat: view.active.chat, seen: rows[2].ts}])
    }

    function test_leavingBeforeTheFrameCannotMarkReadOrRestoreRows() {
      view.openThread(host.threads[1])
      finishHistory(history(view.active.chat))
      view.openThread(host.threads[0])
      compare(view.active.chat, host.threads[0].chat)
      var replacement = history(view.active.chat, 2)
      replacement[1].text = "The other conversation"
      finishHistory(replacement)
      tryCompare(view, "rendered", true)
      compare(host.reads, [{chat: view.active.chat, seen: replacement[1].ts}])
      view.bubbleCursor = 1
      compare(visibleRows(view.bubbleCursorItem).map(row => row.modelData.text), replacement.map(row => row.text))
      compare(view.selectedBubble().text, replacement[1].text)
    }

    function test_switchByKeyboardDuringFillKeepsTheDraftWithItsChat() {
      view.openThread(host.threads[1])
      view.composeEditor.text = "Stay here"
      finishHistory(history(view.active.chat), true)
      keyClick(Qt.Key_1, Qt.ControlModifier)
      compare(view.active.chat, host.threads[0].chat)
      compare(view.composeEditor.text, "")
      compare(view.bubbles.length, 0)
      var rows = history(view.active.chat)
      finishHistory(rows)
      tryCompare(view, "rendered", true)
      view.bubbleCursor = 79
      tryVerify(() => visibleRows(view.bubbleCursorItem).length === rows.length)
      verify(visibleRows(view.bubbleCursorItem).every(row => row.modelData.chat === view.active.chat))
      compare(host.reads, [{chat: view.active.chat, seen: rows[79].ts}])
      compare(host.draftCache[host.threads[1].chat], "Stay here")
    }

    function test_hiddenBeforeTheFirstFrameCannotMarkRead() {
      view.openThread(host.threads[0])
      finishHistory(history(view.active.chat))
      view.surfaceOpen = false
      waitForRendering(view)
      compare(host.reads, [])
      verify(!view.rendered)
      compare(view.seenTs, "")
    }

    function test_reopeningWaitsForANewFrame_data() {
      return [{tag: "panel"}, {tag: "contact review"}]
    }

    function test_reopeningWaitsForANewFrame(data) {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat, 24)
      for (var index = 1; index < rows.length; index++) rows[index].pending = true
      finishHistory(rows)
      tryCompare(view, "rendered", true)
      tryCompare(view, "firstBubble", 0)
      compare(view.seenAfterPaint, rows[0].ts)
      view.scrollConversation(-10000)
      verify(view.readBoundaryVisible(rows[0].ts))
      var review = findChild(view, "blipContactReview")
      if (data.tag === "panel") view.surfaceOpen = false
      else review.opened = true
      compare(view.threadWindow, null)
      view.Window.window.frameSwapped()
      compare(host.reads, [])
      if (data.tag === "panel") view.surfaceOpen = true
      else review.close()
      view.Window.window.frameSwapped()
      compare(host.reads, [])
      tryCompare(view, "seenTs", rows[0].ts)
      compare(host.reads, [{chat: view.active.chat, seen: rows[0].ts}])
    }

    function test_reopeningResumesUnfinishedHistory() {
      view.openThread(host.threads[1])
      function hide() {
        if (!view.rendered) return
        view.renderedChanged.disconnect(hide)
        Qt.callLater(() => view.surfaceOpen = false)
      }
      view.renderedChanged.connect(hide)
      finishHistory(history(view.active.chat))
      tryCompare(view, "surfaceOpen", false)
      verify(view.firstBubble > 0)
      view.surfaceOpen = true
      tryCompare(view, "firstBubble", 0)
      compare(host.reads.length, 1)
    }

    function test_replacedAndHiddenSnapshotsIgnoreEarlierSwaps() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat, 3)
      finishHistory(rows.slice(0, 2))
      view.requestThreadLoad(view.active.chat)
      finishHistory(rows)
      view.surfaceOpen = false
      view.Window.window.afterSynchronizing()
      view.surfaceOpen = true
      view.Window.window.frameSwapped()
      compare(host.reads, [])
      tryCompare(view, "rendered", true)
      compare(host.reads, [{chat: view.active.chat, seen: rows[2].ts}])
    }

    function test_pendingRowsCannotMarkAnUndisplayedMessageRead() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      for (var index = 50; index < rows.length; index++) rows[index].pending = true
      finishHistory(rows)
      tryCompare(view, "rendered", true)
      compare(host.reads, [])
      compare(view.seenTs, "")
      view.bubbleCursor = 79
      tryVerify(() => visibleRows(view.bubbleCursorItem).length === rows.length && visibleRows(view.bubbleCursorItem)[0].height > 0)
      compare(host.reads, [])
      view.bubbleCursor = 49
      view.revealBubbleCursor()
      tryCompare(view, "seenTs", rows[49].ts)
      compare(host.reads, [{chat: view.active.chat, seen: rows[49].ts}])
    }

    function test_cursorCrossingTheFirstBatchStillQuotesTheHighlightedRow() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      finishHistory(rows)
      var first = view.firstBubble
      verify(first > 45)
      for (var index = 79; index >= 45; index--) {
        view.moveBubbleCursor(-1)
        if (index < first) compare(view.firstBubble, 0)
        compare(view.bubbleCursor, index)
        compare(view.bubbleCursorItem.modelData.text, rows[index].text)
      }
      tryCompare(view, "rendered", true)
      tryCompare(view.composeEditor, "activeFocus", true)
      keyClick(Qt.Key_R, Qt.ControlModifier)
      compare(view.composeEditor.text, "> " + rows[45].text + "\n")
    }

    function test_pageAndQuoteWhileHistoryFills() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      finishHistory(rows)
      tryCompare(view.composeEditor, "activeFocus", true)
      tryCompare(view, "rendered", true)
      view.scrollConversation(-120)
      keyClick(Qt.Key_PageUp)
      var selected = view.bubbleCursorItem
      verify(selected)
      var position = selected.mapToItem(view, 0, 0).y
      var index = view.bubbleCursor
      verify(index > 0 && index < 79)
      compare(selected.modelData.text, rows[index].text)
      var editor = messageEditor(selected)
      editor.select(0, 7)
      compare(editor.selectedText, "Message")
      tryVerify(() => visibleRows(selected).length === rows.length && visibleRows(selected)[0].height > 0)
      compare(view.bubbleCursorItem, selected)
      compare(editor.selectedText, "Message")
      fuzzyCompare(selected.mapToItem(view, 0, 0).y, position, 1)
      keyClick(Qt.Key_PageUp)
      verify(view.bubbleCursor < index)
      for (var page = 0; page < 20 && view.bubbleCursor > 0; page++) keyClick(Qt.Key_PageUp)
      compare(view.bubbleCursor, 0)
      compare(view.bubbleCursorItem.modelData.text, rows[0].text)
      keyClick(Qt.Key_R, Qt.ControlModifier)
      compare(view.composeEditor.text, "> " + rows[0].text + "\n")
      compare(host.outbox.busy, false)
    }

    function startHistory(rows) {
      view.openThread(host.threads[1])
      worker("thread.ts")
      tryCompare(view.composeEditor, "activeFocus", true)
      finishHistory(rows)
      view.bubbleCursor = rows.length - 1
      var newest = view.bubbleCursorItem
      view.clearBubbleCursor()
      return newest
    }

    function reload(rows) {
      view.requestThreadLoad(view.active.chat)
      finishHistory(rows)
      tryCompare(view, "rendered", true)
    }

    function test_sameHeightEditThenScrollAndPicture() {
      var rows = history(host.threads[1].chat, 12)
      rows[11].attachments = [{id: "late", name: "photo.png", mime: "image/png"}]
      var newest = startHistory(rows)
      tryVerify(() => view.rendered && newest.height > 0)
      var viewport = newest.parent.parent.parent
      tryVerify(() => viewport.contentHeight > viewport.height + 120)
      var height = viewport.contentHeight
      rows[1].text = "Changed 1"
      reload(rows)
      compare(viewport.contentHeight, height)
      view.scrollConversation(-120)
      var position = viewport.contentY
      verify(!viewport.stick)
      view.attMetrics = {late: {pixelWidth: 180, pixelHeight: 160}}
      view.attFiles = {late: Qt.resolvedUrl("code.ppm").toString()}
      tryVerify(() => viewport.contentHeight > height + 120)
      fuzzyCompare(viewport.contentY, position, 1)
      verify(!viewport.stick)
    }

    function firstFrame(rows) {
      var newest = startHistory(rows)
      newest.parent.ensurePolished()
      view.Window.window.afterSynchronizing()
      view.Window.window.frameSwapped()
      verify(view.rendered)
      verify(view.firstBubble > 0)
      var viewport = newest.parent.parent.parent
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
      return viewport
    }

    function test_firstScrollBeforeLayout() {
      var newest = startHistory(history(host.threads[1].chat))
      verify(view.firstBubble > 0)
      view.scrollConversation(-540)
      var viewport = newest.parent.parent.parent
      compare(view.firstBubble, 0)
      fuzzyCompare(viewport.contentHeight - viewport.height - viewport.contentY, 540, 1)
      tryCompare(view, "rendered", true)
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height + 540, 1)
      compare(host.reads, [])
    }

    function test_firstFrameWheel() {
      var viewport = firstFrame(history(host.threads[1].chat))
      mouseWheel(viewport, 40, 100, 0, 120)
      compare(view.firstBubble, 0)
      fuzzyCompare(viewport.contentHeight - viewport.height - viewport.contentY, 540, 1)
      verify(!viewport.stick)
    }

    function test_scrollBeforeLastBatchLayout() {
      var viewport = firstFrame(history(host.threads[1].chat))
      view.bubbleCursor = 79
      var newest = view.bubbleCursorItem
      while (view.firstBubble > 0) {
        var before = view.firstBubble
        view.fillOlderBubbles()
        verify(view.firstBubble < before)
        if (view.firstBubble) newest.parent.ensurePolished()
      }
      view.scrollConversation(-120)
      newest.parent.ensurePolished()
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height + 120, 1)
    }

    function test_smallerViewDuringFillKeepsTheNewestInSight() {
      var viewport = firstFrame(history(host.threads[1].chat))
      view.bubbleCursor = 79
      var newest = view.bubbleCursorItem
      verify(view.firstBubble > 0)
      var before = viewport.height
      view.anchors.bottomMargin = 60
      tryVerify(function() { return viewport.height < before })
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
      view.scrollConversation(20)
      verify(viewport.stick)
      tryCompare(view, "firstBubble", 0)
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
    }

    function test_leavingTheEndInAnyWayCompletesTheHistory() {
      var viewport = firstFrame(history(host.threads[1].chat))
      verify(view.firstBubble > 0)
      viewport.stick = false
      compare(view.firstBubble, 0)
    }

    function test_dragScrollbarDuringFill() {
      var viewport = firstFrame(history(host.threads[1].chat))
      var bar = viewport.ScrollBar.vertical
      var x = bar.width / 2
      var y = bar.height * (bar.position + bar.size / 2)
      mousePress(bar, x, y)
      compare(view.firstBubble, 0)
      mouseMove(bar, x, y / 2)
      mouseRelease(bar, x, y / 2)
      verify(!viewport.stick)
      verify(viewport.contentY < viewport.contentHeight - viewport.height)
    }

    function test_immediatePageUp() {
      var newest = startHistory(history(host.threads[1].chat))
      verify(view.firstBubble > 0)
      keyClick(Qt.Key_PageUp)
      compare(view.firstBubble, 0)
      var viewport = newest.parent.parent.parent
      var items = visibleRows(newest)
      var edge = items.find(row => row.y >= viewport.contentY - 1)
      compare(view.bubbleCursorItem, edge)
      verify(view.bubbleCursor > 0 && view.bubbleCursor < 79)
      keyClick(Qt.Key_C, Qt.ControlModifier)
      var copy = Array.from(view.children).find(child => child.command && child.command[0] === "/usr/bin/wl-copy")
      verify(copy)
      compare(copy.input, edge.modelData.text)
      keyClick(Qt.Key_R, Qt.ControlModifier)
      compare(view.composeEditor.text, "> " + edge.modelData.text + "\n")
    }

    function test_selectTextDuringFill() {
      var rows = history(host.threads[1].chat)
      var viewport = firstFrame(rows)
      view.bubbleCursor = 78
      var row = view.bubbleCursorItem
      var editor = messageEditor(row)
      var position = row.mapToItem(viewport, 0, 0).y
      editor.select(0, 7)
      compare(view.firstBubble, 0)
      compare(editor.selectedText, "Message")
      fuzzyCompare(row.mapToItem(viewport, 0, 0).y, position, 1)
    }

    function test_pictureDuringFillKeepsNewestVisible() {
      var rows = history(host.threads[1].chat)
      rows[78].attachments = [{id: "late", name: "photo.png", mime: "image/png"}]
      var viewport = firstFrame(rows)
      view.bubbleCursor = 78
      var picture = view.bubbleCursorItem
      var height = picture.height
      var firstAtGrowth
      picture.heightChanged.connect(function() {
        if (picture.height > height + 120 && firstAtGrowth === undefined) firstAtGrowth = view.firstBubble
      })
      view.attMetrics = {late: {pixelWidth: 180, pixelHeight: 160}}
      view.attFiles = {late: Qt.resolvedUrl("code.ppm").toString()}
      tryVerify(() => firstAtGrowth !== undefined)
      verify(firstAtGrowth > 0)
      view.bubbleCursor = 79
      var newest = view.bubbleCursorItem
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
      tryCompare(view, "firstBubble", 0)
      tryVerify(() => visibleRows(newest)[0].height > 0)
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
    }

    function test_shorterReloadAtEnd() {
      var rows = history(host.threads[1].chat)
      var viewport = firstFrame(rows)
      reload(rows.slice(0, 40))
      tryCompare(view, "firstBubble", 0)
      view.bubbleCursor = 39
      var newest = view.bubbleCursorItem
      tryVerify(() => visibleRows(newest)[0].height > 0)
      compare(visibleRows(newest).length, 40)
      fuzzyCompare(newest.mapToItem(viewport, 0, newest.height).y, viewport.height, 1)
      verify(viewport.stick)
    }

    function test_shorterReloadInHistory() {
      var rows = history(host.threads[1].chat)
      var viewport = firstFrame(rows)
      view.scrollConversation(-2000)
      var position = viewport.contentY
      view.bubbleCursor = 79
      var row = visibleRows(view.bubbleCursorItem).find(item => item.y >= position)
      var offset = row.mapToItem(viewport, 0, 0).y
      for (var index = 60; index < rows.length; index++) rows[index].time = ""
      reload(rows.slice(0, 70))
      verify(position > 0 && position < viewport.contentHeight - viewport.height)
      fuzzyCompare(viewport.contentY, position, 1)
      compare(view.firstBubble, 0)
      verify(!viewport.stick)
      verify(row.visible && row.y < position + viewport.height)
      fuzzyCompare(row.mapToItem(viewport, 0, 0).y, offset, 1)
    }

    function test_shorterReloadPastVisibleRow_data() {
      return [{tag: "same screen", count: 74}, {tag: "earlier screen", count: 40}, {tag: "fits", count: 4}]
    }

    function test_shorterReloadPastVisibleRow(data) {
      var rows = history(host.threads[1].chat)
      var viewport = firstFrame(rows)
      view.scrollConversation(-90)
      verify(!viewport.stick)
      reload(rows.slice(0, data.count))
      tryCompare(view, "firstBubble", 0)
      fuzzyCompare(viewport.contentY, Math.max(0, viewport.contentHeight - viewport.height), 1)
      verify(viewport.stick)
      verify(view.readBoundaryVisible(rows[data.count - 1].ts))
    }

    function test_pageBackFasterThanHistoryFills() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      var pages = []
      function pageBack() {
        for (var page = 0; page < 20 && view.bubbleCursor !== 0; page++) {
          view.pageBubbles(-1)
          pages.push(view.bubbleCursor)
        }
      }
      view.renderedChanged.connect(function() {
        if (view.rendered) Qt.callLater(pageBack)
      })
      finishHistory(rows)
      tryVerify(() => pages.length > 0)
      verify(pages[0] > 0 && pages[0] < rows.length - 1)
      for (var page = 1; page < pages.length; page++) verify(pages[page] < pages[page - 1])
      compare(view.bubbleCursor, 0)
      compare(view.bubbleCursorItem.modelData.text, rows[0].text)
    }

    function test_missingAndLatePicturesKeepTheSelectedTextInPlace() {
      view.openThread(host.threads[1])
      var rows = history(view.active.chat)
      rows[68].attachments = [{id: "late", name: "photo.png", mime: "image/png"}]
      rows[76].attachments = [{id: "missing", name: "absent.png", mime: "image/png"}]
      finishHistory(rows)
      tryCompare(view.composeEditor, "activeFocus", true)
      tryCompare(view, "rendered", true)
      view.scrollConversation(-90)
      keyClick(Qt.Key_PageUp)
      var selected = view.bubbleCursorItem
      verify(selected)
      var position = selected.mapToItem(view, 0, 0).y
      var picture = visibleRows(selected).find(row => row.modelData.text === rows[68].text)
      verify(picture)
      var before = picture.height
      view.attMetrics = {late: {pixelWidth: 180, pixelHeight: 160}}
      view.attFiles = {late: Qt.resolvedUrl("code.ppm").toString(), missing: ""}
      tryVerify(() => picture.height > before + 120 && visibleRows(selected)[0].modelData.text === rows[0].text)
      fuzzyCompare(selected.mapToItem(view, 0, 0).y, position, 1)
      compare(view.bubbleCursorItem, selected)
      compare(view.selectedBubble().text, selected.modelData.text)
    }

    function test_twoWindowsKeepTheirOwnDraftDuringFillAndSend() {
      view.openThread(host.threads[1])
      view.composeEditor.text = "First draft"
      var window = createTemporaryObject(appWindow, parent)
      var other = createTemporaryObject(screen, window.contentItem,
                                        {hostWidget: host, splitView: true, readActive: false})
      verify(other.Window.window !== view.Window.window)
      other.openThread(host.threads[1])
      other.composeEditor.text = "Second draft"
      var rows = history(view.active.chat)
      var otherWorker = Array.from(other.children).find(child =>
        child.running && child.scriptTail && child.scriptTail() === "thread.ts")
      otherWorker.finish(JSON.stringify({ok: true, bubbles: rows}))
      finishHistory(rows)
      view.send()
      var sender = worker("wa.ts")
      compare(sender.input, "First draft")
      compare(sender.command[4], host.threads[1].chat)
      compare(host.outbox.queue, [])
      compare(view.composeEditor.text, "")
      compare(other.composeEditor.text, "Second draft")
      view.bubbleCursor = 80
      var pending = view.bubbleCursorItem
      verify(pending && pending.visible)
      tryVerify(() => visibleRows(pending).length === 81)
      tryCompare(other, "rendered", true)
      compare(host.reads, [{chat: view.active.chat, seen: rows[79].ts}])
      compare(pending.modelData.text, "First draft")
      verify(pending.modelData.pending)
      sender.finish("", 69)
      compare(other.composeEditor.text, "Second draft")
      compare(host.draftCache[view.active.chat], "Second draft")
      verify(view.bubbles[80].failed)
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
