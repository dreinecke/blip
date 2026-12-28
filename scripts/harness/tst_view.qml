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
      view.hostWidget.threads = Array.from({length: 300}, function(_, i) {
        return {chat: "chat" + i, name: "Fixture " + i, last_text: "Preview", unread: 0}
      })
      verify(waitForRendering(view))
      verify(view.avatarQueue.length + Object.keys(view.avatarFiles).length < 100)
      keyClick(Qt.Key_End)
      compare(view.cursor, 299)
      tryVerify(function() {
        var y = view.cursorRow.mapToItem(view, 0, 0).y
        return y >= 0 && y < view.height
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
