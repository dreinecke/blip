import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseUiFontSize, scaleFontPx } from "./ui-font";

// Algorithm: The renderer moved from Panel.qml into BlipView.qml in 1.8.0 (shared with the app window).
const panel = readFileSync(new URL("./BlipView.qml", import.meta.url), "utf8");
const outbox = readFileSync(new URL("./Outbox.qml", import.meta.url), "utf8");
// Invariant: C-006: the always-on machinery (poller, watchers, toasts, codes, IPC, the
// app window) moved from BarWidget.qml into Service.qml, Omarchy's service
// singleton, so a hidden bar icon cannot switch the app off. Most invariants
// below span the pair, so `widget` is both files; `barWidget` alone pins the
// bar-side contract (hotkeys, popout, badge) where the file matters.
const service = readFileSync(new URL("./Service.qml", import.meta.url), "utf8");
const barWidget = readFileSync(new URL("./BarWidget.qml", import.meta.url), "utf8");
const widget = service + "\n" + barWidget;
const panelHostFile = readFileSync(new URL("./Panel.qml", import.meta.url), "utf8");
const window = readFileSync(new URL("./BlipWindow.qml", import.meta.url), "utf8");

function handleTextKeySource() {
  const start = panel.indexOf("function handleTextKey");
  const end = panel.indexOf("function unwind");
  return panel.slice(start, end);
}

/** Body of a root-level BlipView function, up to its own closing brace. */
function qmlFunction(name: string) {
  const start = panel.indexOf(`function ${name}(`);
  return panel.slice(start, panel.indexOf("\n  }\n", start));
}

describe("QML safety invariants", () => {
  test("group sends use the cached AppleScript GUID", () => {
    expect(panel).toContain('["--chat-id", String(root.active.guid)]');
    // Invariant: DMs aim at the channel the conversation is on (person fold), never at
    // a group guid; bookkeeping stays on the row's canonical chat.
    expect(panel).toContain('["--to", sendTarget]');
    expect(panel).toContain("var chat = String(root.active.chat)");
  });

  test("thread results are accepted only for the active chat", () => {
    expect(panel).toContain('String(root.active.chat) === root.threadRunningChat');
    expect(panel).toContain("if (!belongsHere) return");
  });

  test("the compose field is never disabled by an in-flight send", () => {
    // Invariant: Disabling the exclusive-keyboard-focus holder dismisses the panel the
    // instant Enter is pressed — the send works but all feedback vanishes.
    expect(panel).not.toContain("!sendProc.running");
  });

  test("compose wraps at the box edge instead of scrolling sideways", () => {
    // Invariant: The width must come from the LAYOUT, never from the text: a bare
    // TextArea's implicitWidth is the unwrapped line, so the RowLayout would
    // grow with what you type and the caret would scroll sideways. It used to
    // be anchors.fill on the slot; it is now the flickable's width, which is
    // the slot's, which is the layout's.
    const start = panel.indexOf("id: composeField");
    expect(start).toBeGreaterThan(-1);
    const compose = panel.slice(Math.max(0, start - 80), start + 2800);
    expect(compose).toContain("ComposerInput {");
    expect(compose).toContain("wrapMode: TextEdit.Wrap");
    expect(compose).toContain("width: composeFlick.width");
    expect(compose).not.toContain("implicitWidth:");
  });

  test("a long draft scrolls to the caret instead of growing past the panel", () => {
    // Invariant: The slot caps at five lines and clips. A TextArea scrolls to its caret
    // ONLY inside a Flickable — anchored to fill the clipped slot it did not,
    // so past the fifth line the text was laid out below the visible area and
    // you typed blind (Fred, 2026-09-07).
    expect(panel).toContain("id: composeFlick");
    expect(panel).toContain("onCursorRectangleChanged: composeFlick.showCaret()");
    const show = qmlFunction("showCaret");
    expect(show).toContain("var c = composeField.cursorRectangle");
    expect(show).toContain("if (c.y < contentY) contentY = Math.max(0, c.y)");
    expect(show).toContain("contentY = Math.min(max, c.y + c.height - height)");
    // Invariant: a drag in the field is text selection, exactly as in the conversation
    const flick = panel.slice(panel.indexOf("id: composeFlick"), panel.indexOf("id: composeField"));
    expect(flick).toContain("interactive: false");
    // Invariant: the border is the slot's: inside the flickable it would scroll away
    expect(panel).toContain("borderSpec: composeField._composeBorder");
    expect(panel).toContain("background: null");
  });

  test("send completion owns immutable chat and draft context", () => {
    expect(service).toContain("readonly property Outbox outbox: Outbox {}");
    expect(outbox).toContain("outbox.completed(sent, reason)");
    // Invariant: the field clears as Enter is pressed; a failure puts the words back
    // only when nothing newer has been typed
    expect(panel).toContain('if (job.owner === root && composeField.text === "" && !drafts[job.chat]) composeField.text = job.text');
  });

  test("a send shows its bubble at once and reloads carry the in-flight ledger on stdin", () => {
    expect(panel).toContain("root.bubbles = root.appendPendingBubble(root.bubbles, text, stamp, localId)");
    expect(outbox).toContain("pending = pending.concat([{ chat: job.chat, text: job.text, ts: job.stamp,");
    expect(panel).toContain("matchedRows: SendState.priorDeliveries(root.bubbles, text)");
    expect(panel).toContain('"--pending-stdin"');
    expect(panel).toContain("threadProc.startWithInput(JSON.stringify(pending))");
    expect(outbox).toContain("SendState.markSendFailed(outbox.pending, sent.localId, reason,");
    expect(panel).toContain('modelData.pending === true ? "Sending…"');
    // Invariant: the read watermark never takes a pending bubble's local-clock stamp
    expect(qmlFunction("applySnapshot")).toContain("SendState.seenThrough(rows, snapshot.partial === true)");
  });

  test("message text leaves this machine on stdin, never in argv (audit #4)", () => {
    expect(panel).toContain('"--text-stdin"');
    expect(outbox).toContain("sender.startWithInput(job.text)");
    expect(panel).not.toContain('["--yes", "--", text]');
  });

  test("a bare URL asks linkpreview.ts and renders the same card", () => {
    expect(panel).toContain("function requestPreview(url)");
    expect(panel).toContain("root.previewScript");
    expect(panel).toContain("readonly property var fetched:");
    expect(panel).toContain("modelData.link || linkRow.fetched || ({})");
    // Invariant: an Apple card still comes from the ssh-fetched attachment, ours from disk
    expect(panel).toContain("String((linkRow.fetched && linkRow.fetched.image)");
  });

  test("an arriving link opens the sheet only on a surface already open", () => {
    expect(widget).toContain("function shareArrivingLink(link)");
    expect(widget).toContain("d.links[d.links.length - 1]");          // newest only, never a queue
    expect(widget).toContain("link.urls.map(String) : [String(link.url)]");   // all of that message's links
    expect(widget).toContain("popout.opened === true");               // panel must already be open
    expect(widget).toContain("root.windowVisible");                   // or the app window
  });

  test("a link you SEND opens the sheet too, and the app button asks the host", () => {
    expect(panel).toContain("var sentUrls = root.allUrls(job.text)");
    expect(panel).toContain("root.openShare(sentUrls, true)");
    expect(panel).toContain("function openApp()");
    expect(panel).toContain('hostWidget.showApp()');
    // Algorithm: the popout gets out of the way, and closes BEFORE the window is shown —
    // inside showApp(), so double-click, ⇱ and IPC `app` (SUPER+M) all agree
    const showApp = widget.slice(widget.indexOf("function showApp()"), widget.indexOf("function anySurfaceOpen"));
    expect(showApp.indexOf("popout.close()")).toBeLessThan(showApp.indexOf("ensureWindow()"));
    expect(showApp.indexOf("popout.close()")).toBeGreaterThan(-1);
    // Invariant: FORK: the header buttons carry their name as the LABEL, so the tooltip
    // that used to repeat the action is gone. What must not come back is a KEY
    // in one: SUPER+M is an optional binding from the README, and Omarchy's
    // own tooltips name no keys.
    expect(panel).toContain("text: button.iconText");
    expect(panel.match(/HeaderButton \{/g)).toHaveLength(3);
    // Invariant: The shell's own icon set (Nerd Font Material), not an emoji.
    expect(panel).toContain('iconText: "\\u{F03CC} App"');
    expect(panel).not.toContain('tooltipText: "SUPER+M"');
  });

  test("group rows and tiles show the GROUP's photo, never the last speaker's", () => {
    const bind = 'root.isGroupId(String(modelData.chat || "")) ? String(modelData.chat) : String(modelData.handle || modelData.chat || "")';
    expect(panel.split(bind).length - 1).toBe(2);   // list row + pinned tile
    expect(panel).not.toContain('if (!root.isGroupId(String(modelData.chat || ""))) root.requestAvatar(avatarHandle)');
    expect(panel).not.toContain('if (handle === "" || isGroupId(handle)) return');
    expect(panel).toContain('avatarProc.command = ["bun", root.avatarScript, "--retry", avatarProc.handle]');
    expect(panel).toContain("function retryBareAvatars()");
    expect(panel).toContain("if (surfaceOpen) root.retryBareAvatars()");
  });

  test("ui_font_size scales Blip text without touching Omarchy", () => {
    expect(widget).toContain("ui_font_size");
    expect(widget).toContain("root.uiFontSize");
    expect(panel).toContain("readonly property int fontBodySmall");
    expect(panel).toContain("uiFontScale");
    expect(panel).not.toContain("font.pixelSize: Style.font.");
    expect(parseUiFontSize("")).toBe(0);
    expect(parseUiFontSize("ui_font_size=14\n")).toBe(14);
    expect(parseUiFontSize("ui_font=theme\nui_font_size=14")).toBe(14);
    expect(parseUiFontSize("ui_font_size=3")).toBe(9);
    expect(parseUiFontSize("ui_font_size=99")).toBe(24);
    expect(scaleFontPx(11, 0, 11)).toBe(11);
    expect(scaleFontPx(11, 14, 11)).toBe(14);
    expect(scaleFontPx(10, 14, 11)).toBe(13);
  });

  test("share sheet: right-click a link, URL on stdin, never argv", () => {
    expect(panel).toContain("function openShare(u, auto)");
    expect(panel).toContain("qrProc.startWithInput(url)");
    expect(panel).toContain("sendShareProc.startWithInput(url)");
    expect(panel).toContain('localsend --headless send "$2"');
    expect(panel).toContain('onTapped: root.openShare(String(linkCard.link.url || ""))');
    expect(panel).toContain('if (shareUrl !== "") { closeShare(); return true }');
    const shareFn = widget.slice(widget.indexOf("function share(url: string)"), widget.indexOf("function compose("));
    expect(shareFn).toContain("if (!root.automationOn) return root.automationOff");
    // Algorithm: With no bar popout (icon hidden) the share sheet falls back to the app
    // window rather than reporting "no panel" (C-006).
    expect(shareFn).toContain("root.ensureWindow()");
    // Invariant: never the URL as an argv element of qrencode / localsend
    expect(panel).not.toContain('qrencode", ');
    expect(panel).not.toContain("localsend --headless send \"$2\" \"$3\"");
  });

  test("IPC goto only E.164-ifies a full number, never a short code", () => {
    expect(widget).toContain('/^[0-9]{10,}$/.test(want)');
    expect(widget).not.toContain('/^[0-9]+$/.test(want)');
  });

  test("status names the read-push policy, and does not call the watcher a push", () => {
    // Invariant: `push=` was the message WATCHER; read-pushing had no status surface at
    // all, so "reads are not reaching my phone" could not be told apart from a
    // policy that was never going to push (Fred, 2026-09-08). The default,
    // "all", pushes only on the mark-all gesture.
    expect(widget).toContain('+ " watch=" + root.watchAlive');
    expect(widget).toContain('+ " read_push=" + (root.readPush !== "" ? root.readPush : "?")');
    expect(widget).not.toContain('" push=" + root.watchAlive');
    expect(widget).toContain('if (typeof d.readPush === "string") root.readPush = d.readPush');
  });

  test("IPC window reports what it did, not a property that has not settled", () => {
    // Invariant: ensureWindow() defers `visible = true` to a callLater, so reading
    // windowVisible straight after showing still says hidden: `window` answered
    // "window hidden" on BOTH paths and could never report a window it had just
    // shown. Found by driving the live IPC surface, 2026-09-07.
    expect(widget).toContain('return root.toggleWindow() ? "window shown" : "window hidden"');
    expect(widget).toContain("if (root.windowVisible) { hideWindow(); return false }");
    expect(widget).not.toContain('root.toggleWindow(); return root.windowVisible');
  });

  test("navigating away dismisses the share sheet", () => {
    // Invariant: The sheet auto-opens on an ARRIVING link. Without this it survived into
    // the next conversation, and resetToList() (which the host runs on every
    // open) brought a stale sheet back over the list. Found live, 2026-09-07.
    // resetToList() and back() empty the pane through clearThread(), which
    // closes the sheet; openThread() closes it itself before showing the next.
    expect(qmlFunction("clearThread")).toContain("closeShare()");
    for (const fn of ["resetToList", "back"]) expect(qmlFunction(fn)).toContain("clearThread()");
    expect(qmlFunction("openThread")).toContain("closeShare()");
    // Invariant: Esc still closes the sheet BEFORE it unwinds the view (Astra A#7)
    expect(panel).toContain('if (root.shareUrl !== "") root.closeShare(); else if (root.bubbleCursor >= 0)');
  });

  test("IPC goto refuses an id that is not one, instead of opening a blank thread", () => {
    // Invariant: `goto ""` opened a nameless thread with no header that nothing could
    // send to — a script with an unset variable is how you get there. Found by
    // driving the live IPC surface, 2026-09-07. An id that merely LOOKS like a
    // handle but is unknown still opens, on purpose (start a new conversation).
    expect(widget).toContain('if (raw === "" || !/^[A-Za-z0-9._@:;$-]{1,256}$/.test(raw)) return false');
    expect(widget).toContain('return root.show(chat) ? "shown" : "not a conversation id"');
    // Invariant: show() must report failure rather than the handler assuming success:
    // a bar widget whose popout is not ready yet returns false instead of
    // silently falling through to the app window (C-006).
    expect(widget).toContain("if (panelHost) return false");
  });

  test("read marks are queued and only applied after a successful load", () => {
    expect(widget).toContain("property var refreshQueue: []");
    expect(widget).not.toContain("property var queued: null");
    const snapshot = qmlFunction("applySnapshot");
    expect(snapshot).toMatch(/if \(snapshot.ok !== true\) \{[^}]*return/);
    expect(snapshot).toContain('setThreadState("painting")');
    expect(snapshot).not.toContain("markRead(");
    const finish = qmlFunction("finishSnapshot");
    const ready = finish.indexOf('setThreadState("ready", seen)');
    expect(ready).toBeGreaterThan(-1);
    expect(finish.indexOf("markRead(String(active.chat), seen)")).toBeGreaterThan(ready);
  });

  test("app window routes n, slash, digits, and Esc through catch helpers", () => {
    expect(window).toContain("view.catchNavText(");
    expect(window).toContain("view.catchEscape()");
    expect(window).toContain("navCatcher.forceActiveFocus()");
    expect(window).toContain("win.navText(");
    const nav = window.slice(window.indexOf("function navText"), window.indexOf("function saveWinState"));
    expect(nav.indexOf("var typed = event.text")).toBeLessThan(nav.indexOf("Qt.Key_1"));
    expect(nav).toContain("Qt.ShiftModifier");
  });

  test("handleTextKey runs slash, n, and 1-9 before the inThread return", () => {
    const fn = handleTextKeySource();
    expect(fn.indexOf('text === "/"')).toBeLessThan(fn.indexOf("inThread"));
    expect(fn.indexOf('text === "n"')).toBeLessThan(fn.indexOf("inThread"));
    expect(fn.indexOf('text >= "1"')).toBeLessThan(fn.indexOf("inThread"));
    expect(fn).toContain("if (i < 0 || i >= threads.length) return false");
    expect(fn).toContain("openThread(threads[i])");
  });

  test("1-9 still jumps, with no digit drawn anywhere (Fred, 2.3.1)", () => {
    // Invariant: The label was a hint, never the mechanism: handleTextKey indexes
    // threads[] directly. Drawing it also cost every conversation row a blank
    // left gutter, because a fixed-width column stayed reserved when the text
    // was empty — which it always is once nine pins own 1-9.
    expect(panel).not.toContain("threadHotkey");
    expect(panel).toContain('if (text >= "1" && text <= "9")');
    expect(panel).toContain("openThread(threads[i])");
    const catcher = panel.slice(panel.indexOf("function catchNavText"), panel.indexOf("function catchEscape"));
    expect(catcher).toContain('text >= "1" && text <= "9"');
    expect(catcher).toContain("root.draftPath");
    expect(catcher).toContain("return handleTextKey(text) === true");
    const fn = handleTextKeySource();
    expect(fn).toContain("if (searching || newMode) return false");
  });

  test("conversation search is scheduled from the field text, people first", () => {
    expect(panel).toContain("onTextEdited: root.scheduleSearch(text.trim())");
    expect(panel).toContain("function scheduleSearch");
    expect(panel).toContain("function conversationHits");
    expect(panel).toContain("id: searchWatch");
    expect(panel).toContain("function searchThreads");
    expect(panel).toContain("searchProc.startWithInput(JSON.stringify({ query: query, threads: searchThreads() }))");
    expect(panel).toContain("onAccepted: root.acceptSearchField()");
  });

  test("new-message contact search is scheduled from the field text, not only Enter", () => {
    expect(panel).toContain("function scheduleContactSearch");
    expect(panel).toContain("function newFieldQuery");
    expect(panel).toContain("id: newSearchWatch");
    expect(panel).toContain("onTextEdited: root.scheduleContactSearch(text.trim())");
    expect(panel).toContain("newSearchTimer.restart()");
    expect(panel).not.toContain("forceLayout");
    expect(panel.indexOf("onAccepted: root.acceptNewField()")).toBeGreaterThan(-1);
  });

  test("every cursor move keeps its row in view and stops at the ends", () => {
    // Invariant: The list is a multi-section Column, so there is no ListView to do this;
    // each move function ends by scrolling its row into the viewport. A modulo
    // here would bring the wrap-around back.
    for (const name of ["moveCursor", "moveSearchCursor", "moveNewCursor"]) {
      const fn = qmlFunction(name);
      expect(fn).toContain("Math.max(0, Math.min(");
      expect(fn).not.toContain("%");
      // Invariant: the thread cursor goes through cursorMoved() (scroll + split-view preview)
      expect(fn).toMatch(/scrollCursorIntoView\(\)|cursorMoved\(\)/);
    }
    const scroll = qmlFunction("scrollCursorIntoView");
    expect(scroll).toContain("row.mapToItem(threadFlick.contentItem, 0, 0)");
    expect(scroll).toContain("Math.min(maxY, bottom + margin - threadFlick.height)");
  });

  test("rows register themselves as the cursor row instead of scanning threads", () => {
    // Invariant: threadIndex() walked every thread per row per keypress; cursorChat is one
    // string compare, and the row that matches hands itself to cursorRow so
    // the move functions never translate indexes between the four models.
    expect(panel).not.toContain("threadIndex(");
    expect(panel.split("root.cursorChat === String(modelData.chat)").length - 1).toBe(2);
    // Invariant: the highlight hides while the search field has focus; the cursor itself stays
    expect(panel).toContain("readonly property bool cursorShown: !searchField.activeFocus");
    expect(panel.split("(hasCursor && root.cursorShown)").length - 1).toBe(2);
    expect(panel.split("onHasCursorChanged: if (hasCursor) root.cursorRow = ").length - 1).toBe(4);
  });

  test("leaving a field or a conversation brings the cursor row back", () => {
    // Invariant: startSearch/startNew scroll to the top (the field sits above the rows)
    // and back() parks a mouse user there; the keyboard cursor is restored
    // after the rows have been rebuilt, hence the deferral.
    expect(qmlFunction("startSearch")).toContain("threadFlick.contentY = 0");
    expect(qmlFunction("startNew")).toContain("threadFlick.contentY = 0");
    expect(qmlFunction("exitSearch")).toContain("Qt.callLater(scrollCursorIntoView)");
    expect(qmlFunction("exitNew")).toContain("Qt.callLater(scrollCursorIntoView)");
    const back = qmlFunction("back");
    expect(back).toContain("threadFlick.contentY = 0");
    expect(back.indexOf("threadFlick.contentY = 0")).toBeLessThan(back.indexOf("scrollCursorIntoView()"));
    // Invariant: Down in an empty field starts from the first row; Esc keeps the old cursor.
    expect(panel.split('if (text === "") root.listFromTop()').length - 1).toBe(2);
    expect(qmlFunction("listFromTop")).toContain("cursor = 0");
  });

  test("app window walks the list with Up/Down/Enter only while no editor has focus", () => {
    expect(window).toContain("view.catchNavKey(event.key)");
    const fn = qmlFunction("catchNavKey");
    expect(fn.indexOf("if (editorActive) return false")).toBeLessThan(fn.indexOf("Qt.Key_Down"));
    expect(fn).toContain("moveCursor(1)");
    expect(fn).toContain("moveCursor(-1)");
    expect(fn).toContain("activateCursor()");
    // Invariant: Right steps into the compose field (committing a peek); Left in an
    // empty compose field steps back, with text it stays a caret move.
    expect(fn).toContain("if (key === Qt.Key_Right && inThread) { composeField.forceActiveFocus(); return true }");
    expect(panel).toContain('if (root.splitView && cursorPosition === 0 && root.shareUrl === "") root.navigationFocusRequested()');
  });

  test("Omarchy's shell toggle can find the panel", () => {
    // Invariant: Bar.findPanelWidget wants open(), close() and `opened` on the widget
    // item; drop `opened` and every SUPER+CTRL panel hotkey silently skips Blip.
    expect(barWidget).toContain("readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false");
    expect(barWidget).toContain("function open() {");
    expect(barWidget).toContain("function close() {");
  });

  test("the always-on machinery lives on the service, not the bar widget (C-006)", () => {
    // Invariant: Hiding Blip's bar icon must never switch off iMessage (9 Nov 2026,
    // Q-047). Omarchy loads the service singleton for enabled plugins whether
    // or not a bar entry exists, so the poller, watchers, IPC and the app
    // window live there; the bar file is only badge, popout and clicks.
    const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));
    expect(manifest.kinds).toContain("service");
    expect(manifest.kinds).toContain("bar-widget");
    expect(manifest.entryPoints.service).toBe("Service.qml");
    expect(manifest.entryPoints.barWidget).toBe("BarWidget.qml");
    expect(service).toContain("id: collector");
    expect(service).toContain("id: watchProc");
    expect(service).toContain("id: waWatchProc");
    expect(service).toContain("IpcHandler {");
    expect(service).toContain("function ensureWindow()");
    expect(barWidget).not.toContain("id: collector");
    expect(barWidget).not.toContain("IpcHandler {");
    expect(barWidget).toContain("bar.shell.serviceFor(root.moduleName)");
    // Algorithm: The popout is bar-anchored and stays on the bar widget, registered with
    // the service; the service falls back to the app window when it is absent.
    expect(service).toContain("property var panelHost: null");
    expect(service).toContain("function registerPanel(host)");
    expect(service).toContain("function unregisterPanel(host)");
    expect(barWidget).toContain("service.registerPanel(root)");
    // Invariant: QML has no bare `onDestruction` handler on an Item — it must be the
    // attached Component.onDestruction, or the whole bar widget fails to load
    // (caught live at the first C-006 deploy, 10 Nov 2026).
    expect(barWidget).toContain("Component.onDestruction: if (service) service.unregisterPanel(root)");
    expect(barWidget).not.toContain("\n  onDestruction:");
    // Invariant: The service is the single poller and the single IPC endpoint — no
    // leader gating left over from the per-screen bar-widget days.
    expect(service).toContain("running: true                       // Invariant: the single poller, icon or no icon");
    expect(service).toContain("enabled: true");
    expect(barWidget).not.toContain("id: watchProc");
    expect(barWidget).not.toContain("id: waWatchProc");
    // Invariant: Hostile-review fixes, all three shipped bugs before the first deploy:
    // (1) QML ids are component-scoped — the service must read the popout
    // through a real property on the bar widget, never panelHost.panelLoader.
    expect(barWidget).toContain("readonly property var panel: panelLoader.item");
    expect(service).toContain("readonly property var popout: panelHost ? panelHost.panel : null");
    expect(service).not.toContain("panelHost.panelLoader");
    // Invariant: (2) Panel identity (Omarchy's owner / switchPanelFrom) is the BAR
    // WIDGET, while message state comes from the service — two properties.
    expect(panelHostFile).toContain("property var barHost: null");
    expect(panelHostFile).toContain("readonly property var barIdentity: barHost || root");
    expect(barWidget).toContain("target.barHost = root");
    expect(barWidget).toContain("target.hostWidget = service");
    // Algorithm: (3) compose/bubbles/find/newchat keep working with only the app window:
    // BlipWindow proxies the four view methods, IPC routes popout-or-window.
    expect(window).toContain("function composeAndSend(text)");
    expect(window).toContain("function bubbleModel()");
    expect(window).toContain("function searchFor(query)");
    expect(window).toContain("function newChatFor(query)");
    expect(window).toContain('if (!win.visible) return "window closed — open the conversation first"');
    expect(service).toContain("return w.composeAndSend(text)");
    expect(service).toContain("w ? w.bubbleModel()");
    expect(service).toContain("w ? w.searchFor(query)");
    expect(service).toContain("w ? w.newChatFor(query)");
  });

  test("keys and wheel scroll the conversation through one stick-aware helper", () => {
    // Invariant: Two writers of flick.contentY would drift on the bottom-stick, which
    // gates the deferred push reload; the wheel handler must go through it.
    expect(qmlFunction("scrollConversation")).toContain("flick.stick = flick.contentY >= max - 4");
    expect(panel).toContain("root.scrollConversation(-delta)");
    expect(panel.split("flick.stick = flick.contentY >= max - 4").length - 1).toBe(1);
    expect(panel).not.toContain("var atLineStart");
    expect(panel).not.toContain("conversationStep");
    // Invariant: PgUp/PgDn select the edge bubble regardless of text, and page when already there
    expect(panel).toContain("if (event.modifiers & Qt.ShiftModifier) root.moveBubbleCursor(dir)");
    expect(panel).toContain("else root.pageBubbles(dir)");
    const page = qmlFunction("pageBubbles");
    expect(page.indexOf("if (edge === bubbleCursor && bubbleCursorItem)")).toBeLessThan(page.indexOf("scrollConversation(dy < 0 ?"));
    // Invariant: only a WHOLLY visible row counts as the edge, else a sliver of the row above turns paging into single steps
    expect(qmlFunction("edgeVisible")).toContain("y >= top - 1 : y + it.height <= bottom + 1");   // shared with the lists
    expect(page).toContain("edgeVisible(flick, items, dy)");
    expect(page).toContain("leaveBubbles()");
  });

  test("draft navigation keeps normal caret movement and clears history selection", () => {
    // Invariant: The selection is a target for actions; it must never outlive the rows
    // it indexes (a reload renumbers them) and Esc must drop it before leaving.
    expect(panel).toMatch(/onBubblesChanged:\s*\{\s*clearBubbleCursor\(\)/);
    // Invariant: the band and the list rows take the theme's hover-cursor colour/alpha through
    // one property, like Omarchy's own rows; its default is never copied by hand
    expect(panel).toContain("readonly property color hoverFill: Style.hoverFillFor(foreground, accent)");
    expect(panel).not.toContain("foreground.b, 0.08)");
    expect(panel).toContain("onHasCursorChanged: if (hasCursor) root.bubbleCursorItem = bubbleRow");
    expect(panel).toContain("if (root.bubbleCursor >= 0) root.leaveBubbles(); else root.back()");
    const move = qmlFunction("moveBubbleCursor");
    expect(move).toContain("bubbleCursor = n - 1");            // Up from nothing = newest
    expect(move).toContain("leaveBubbles()");                  // Down past newest = same exit as Esc
    expect(qmlFunction("leaveBubbles")).toContain("scrollConversation(flick.contentHeight)");
    expect(panel).toContain("event.key === Qt.Key_Home || event.key === Qt.Key_End");
    expect(panel).toContain("root.clearBubbleCursor()\n                    event.accepted = composeField.moveAtBoundary(event.key, event.modifiers)");
    expect(panel).not.toContain("var onFirstLine");
  });

  test("bubble actions reuse the click handlers and never steal a real send", () => {
    // Invariant: Enter/Ctrl+C/Ctrl+R act on the selection only with an empty field and
    // no queued file — a queued file's Enter is a send, and must stay one.
    expect(panel).toContain('var b = empty && root.draftPath === "" ? root.selectedBubble() : null');
    const open = qmlFunction("openBubble");
    expect(open).toContain("openAttachment(b.attachments[0])");
    expect(open).toContain("openShare(urls, false)");   // a link goes to the sheet, never straight to the browser
    expect(panel).toContain("root.copyBubble(b)");
    const copy = qmlFunction("copyBubble");
    expect(copy.indexOf("copyText(t)")).toBeLessThan(copy.indexOf("copyAttachment("));  // text wins
    // Invariant: the image reaches wl-copy as an argument, never interpolated into the shell script
    expect(panel).toContain(`'wl-copy --type "$1" < "$2"', "sh", mime, String(d.path || "")`);
    // Invariant: HEIC arrives as JPEG (fetch.ts wantsJpeg): the clipboard type must say so
    expect(panel).toContain('root.fetchJobMime === "image/heic" || root.fetchJobMime === "image/heif" ? "image/jpeg"');
    // Invariant: the inline preview stays put while the original is fetched for the clipboard
    expect(panel).toContain('var keepInline = root.fetchJobAction === "copy" && !!root.attFiles[id]');
    expect(panel).not.toContain("fetchJobOpen");
    expect(qmlFunction("quoteBubble")).toContain("leaveBubbles()");
    // Invariant: Empty status does not reserve a row; only failures are red.
    expect(panel).toContain('visible: root.note !== ""');
    expect(panel).toContain("color: calm ? root.dim : root.urgent");
    // Invariant: secondary text dims by alpha, which reads right on light and dark themes alike;
    // Qt.darker on the foreground only works on a dark one
    expect(panel).toContain("readonly property color dim: Qt.alpha(foreground, 0.66)");
    expect(panel).not.toMatch(/Qt\.darker\((root\.)?foreground/);
  });

  test("a peeked thread is not read until the reader commits", () => {
    expect(qmlFunction("markRead")).toContain("if (hostWidget && readActive && !peeking) hostWidget.markThreadRead(chat, seen)");
    expect(qmlFunction("finishSnapshot").match(/markRead\(String\(active.chat\), seen\)/g)).toHaveLength(1);
    expect(panel).not.toContain("root.hostWidget.markThreadRead(");
    expect(panel).toContain("onActiveFocusChanged: if (activeFocus) root.commitPeek()");
    expect(qmlFunction("commitPeek")).toContain("if (inThread) markRead(String(active.chat), seenTs)");
    expect(qmlFunction("markRead")).toContain("if (!surfaceOpen || !rendered || !seen) return");
    expect(window).toContain("readonly property bool peeking: view.peeking");
    expect(widget).toContain("w.inThread === true && w.peeking !== true");
  });

  test("peeking is split-view only, debounced, and cleared on the way out", () => {
    expect(panel).toContain("Timer { id: peekTimer;");
    // Invariant: Leaving the list for a field ends a peek; an opened thread stays.
    expect(qmlFunction("startSearch")).toContain("endPeek()");
    expect(qmlFunction("startNew")).toContain("endPeek()");
    expect(qmlFunction("endPeek")).toContain("if (peeking) clearThread()");
    expect(qmlFunction("peekCursor")).toContain("!cursorShown");
    // Invariant: The sidebar's spacing must not follow inThread in split view (8px shift).
    expect(panel).toContain("spacing: root.splitView ? Style.space(10) : (root.inThread ? Style.space(2) : Style.space(6))");
    // Invariant: one place empties the pane; back() and resetToList() go through it
    expect(qmlFunction("clearThread")).toContain("peekTimer.stop()");
    expect(qmlFunction("clearThread")).toContain("peeking = false");
    for (const name of ["back", "resetToList"]) expect(qmlFunction(name)).toContain("clearThread()");
    expect(qmlFunction("moveCursor")).toContain("cursorMoved()");
  });

  test("PgUp/PgDn/Home/End page whichever list is showing, in both hosts", () => {
    // Invariant: One edge finder and one pager for all three lists; the panel parks
    // list-mode focus inside the view so the keys its catcher ignores arrive.
    expect(qmlFunction("edgeVisible")).toContain("y >= top - 1 : y + it.height <= bottom + 1");
    const list = qmlFunction("activeList");
    for (const rep of ["newRepeater", "searchRepeater", "pinnedRepeater", "chronologicalRepeater"]) expect(list).toContain(rep);
    expect(qmlFunction("catchNavKey")).toContain("return listShowing && catchPagingKey(key)");
    // Algorithm: paging and Home/End arm the split-view preview exactly like the arrows do
    expect(qmlFunction("cursorMoved")).toContain("if (splitView) peekTimer.restart()");
    expect(list).toContain("set: function(i) { cursor = i; cursorMoved() }");
    expect(list).toContain("indexOf: function(it) { return indexOfChat(it.modelData.chat) }");
    expect(panel).not.toContain("function edgeVisibleBubble");   // one edge finder for bubbles and lists
    expect(panel.split("else if (root.catchPagingKey(event.key)) event.accepted = true").length - 1).toBe(2);
    expect(panelHostFile).toContain("focusTarget: view.inThread ? view.composeEditor : view.navigationKeys");
    expect(panelHostFile).toContain("onNavigationFocusRequested: view.navigationKeys.forceActiveFocus()");
  });

  test("an old toast can still reopen its conversation (omarchy-exec-argv)", () => {
    // Invariant: --action=default dies with the notify-send process after eight seconds.
    // The hint is what Omarchy persists, so a row in the notification center
    // is still clickable a week later. If this disappears, old iMessage
    // notifications go inert again and nothing else fails.
    expect(widget).toContain('"--hint=string:omarchy-exec-argv:"');
    expect(widget).toContain('root.moduleName, "goto", chatArg');
    // Invariant: The chat id goes in as its own argv element, never inside a shell
    // string, and only when it is shaped like a handle.
    expect(widget).toContain("JSON.stringify(");
    expect(widget).toContain("/^[A-Za-z0-9._@:;$-]{1,256}$/.test(chatArg)");
    expect(widget).not.toContain('"bash", "-c"');
  });
});

describe("media renders at its intended scale", () => {
  test("attachment sizing honours the header pixel density from fetch.ts", () => {
    expect(panel).toContain("Number(chipRow.imageMetrics.pixelWidth) / pixelRatio");
    expect(panel).toContain("Math.min(maxW, naturalWidth)");
  });

  test("message links inherit the bubble's text color", () => {
    expect(panel).toContain("function richMessageHtml(html, linkColor)");
    expect(panel).toContain("root.richMessageHtml(");
  });

  test("tall link artwork keeps its aspect ratio", () => {
    expect(panel).toContain("Math.min(Style.space(480)");
    expect(panel).toContain("fillMode: Image.PreserveAspectFit");
  });
});

// Invariant: A merge conflict marker is valid TEXT, so every string-matching test in this
// file passes with one sitting in the middle of a QML file — while Quickshell
// refuses to load the type and BOTH surfaces render empty. That shipped in
// 2.3.2 (BlipView's compose block, PR #28 vs #30) and was invisible until the
// post-deploy log scan. Cheapest possible guard.
test("the marker check reports only the first conflicting line", () => {
  expect(firstConflict("Example.qml", "clean\n<<<<<<< branch\n=======\n>>>>>>> other")).toBe("Example.qml:2: <<<<<<< branch");
  expect(firstConflict("Example.qml", "text: '======='\n========")).toBeUndefined();
});

function firstConflict(file: string, source: string): string | undefined {
  const lines = source.split("\n");
  const index = lines.findIndex(line => /^(<{7}|={7}|>{7})(\s|$)/.test(line));
  if (index >= 0) return file + ":" + (index + 1) + ": " + lines[index];
}

test("no source file carries a merge conflict marker", () => {
  const files = {
    "BlipView.qml": panel, "BarWidget.qml": barWidget, "Service.qml": service,
    "Panel.qml": panelHostFile, "BlipWindow.qml": window,
  };
  for (const [file, source] of Object.entries(files))
    expect(firstConflict(file, source)).toBeUndefined();
});

// Invariant: Pinned threads render ONLY in the grid (the list is unpinnedThreads), and
// 2.3.1 removed the count under each tile. That left a bold 11px caption as a
// pinned conversation's only unread signal — one unread in a pinned group
// showed badge 1 and "nothing new in the app". The tile carries the same blue
// dot the list rows do.
test("a pinned tile shows the unread dot", () => {
  expect(panel).toContain("id: pinnedUnreadDot");
  const dot = panel.slice(panel.indexOf("id: pinnedUnreadDot"), panel.indexOf("id: pinnedUnreadDot") + 700);
  expect(dot).toContain("visible: root.needsAttention(modelData)");
  expect(dot).toContain("color: root.mineFill");
});

// Invariant: FORK (Dave, 2026-09-14): an unread conversation in the list is marked three
// ways — the name, a ring around the picture, and a tint behind the whole row —
// and the row tint must stay FAINTER than the hover fill. If the two ever match,
// hovering an unread row looks like nothing happened.
test("an unread conversation is tinted and ringed, and hover still reads over it", () => {
  expect(panel).toContain("readonly property color unreadFill: Util.alpha(accent, Style.hoverFillAlpha * 0.6)");
  expect(panel).toContain(
    "color: threadRow.highlighted ? root.hoverFill\n                         : (root.needsAttention(threadRow.modelData) ? root.unreadFill : \"transparent\")");
  // Invariant: The ring is drawn over the photo, so it comes AFTER the image and the
  // initials inside the avatar circle — a border on the circle itself would sit
  // behind the masked image that fills it.
  const circle = panel.slice(panel.indexOf("id: avatarCircle"), panel.indexOf("id: avatarCircle") + 4600);
  expect(circle).toContain("border.color: root.accent");
  expect(circle).toContain("visible: root.needsAttention(modelData)");
  expect(circle.indexOf("border.color: root.accent")).toBeGreaterThan(circle.indexOf("id: avatarImg"));
});

// Invariant: FORK (Dave, 2026-09-19): the badge counts CONVERSATIONS with at least one
// unread message, not the total unread messages. Three places recompute it —
// the collector result, the optimistic single-thread read, and a follower
// bar's state.json read — and they must all use the same unit.
test("the badge counts conversations with unread, not total messages", () => {
  expect(widget).toContain("function countUnreadThreads(list)");
  expect(widget).toContain("root.unread = root.countUnreadThreads(list)");
  expect(widget).toContain("unread = countUnreadThreads(list)");
  // Invariant: the follower reads the folded ledger: one key per conversation
  expect(widget).toContain("if ((Number(counts[k]) || 0) > 0) n++");
  // Invariant: the message-summing reduce is gone entirely
  expect(widget).not.toContain("n + (Number(t.unread) || 0)");
});

// Invariant: FORK (Dave, 2026-09-19): the sidebar lists unread conversations above read
// ones. collector.ts owns the rule; overlayThreads re-sorts shallow results
// with this QML twin, and the twin must agree or a shallow poll reshuffles
// the list a second after a deep run ordered it.
test("the QML comparator floats unread threads like collector.ts does", () => {
  const cmp = widget.slice(widget.indexOf("function compareThreads"), widget.indexOf("function compareThreads") + 800);
  expect(cmp).toContain("var au = (Number(a.unread) || 0) > 0, bu = (Number(b.unread) || 0) > 0");
  expect(cmp).toContain("if (au !== bu) return au ? -1 : 1");
  // Invariant: the unread rule sits AFTER the pin block: pins keep their chosen place
  expect(cmp.indexOf("if (au !== bu)")).toBeGreaterThan(cmp.indexOf("if (ap && bp)"));
});

// Invariant: FORK: both accents follow the theme. Upstream pins them to iMessage blue
// (2.3.3) because several Omarchy themes use red, and red reads as an error on
// both a dot and a bubble. These two tests guard what must hold EITHER way:
// the signal is never painted in the theme's own foreground colour, where it
// would stop being a signal at all.
test("the icon's unread dot falls back to blue on a theme with no accent", () => {
  // Invariant: Commons.-qualified for Qt 6.12, whose QtQuick exports its own Color
  // singleton that would otherwise shadow qs.Commons's (Omarchy 4.0.6).
  expect(widget).toContain('themeHasAccent ? Commons.Color.accent : "#0a84ff"');
  expect(widget).toContain("Commons.Color.accent.toString() !== Commons.Color.foreground.toString()");
});

test("bubble text picks its colour against the fill rather than assuming white", () => {
  // Invariant: The fill is the theme's accent now, so it can be pale; white on a pale
  // accent is unreadable. The luminance rule is what keeps it legible.
  expect(panel).toContain('themeHasAccent ? Commons.Color.accent : "#0a84ff"');
  expect(panel).toContain("0.299 * mineFill.r + 0.587 * mineFill.g + 0.114 * mineFill.b");
  expect(panel).not.toContain('readonly property color mineText: "#ffffff"');
});

// Invariant: FORK: the header does not draw the version (Dave, 2026-09-13). The host
// still reads it from manifest.json and still exposes it, so the number has
// one source if anything ever wants it again — what this guards is that the
// reader was not ripped out along with the label.
test("the version is still read from manifest.json, and no longer drawn", () => {
  expect(widget).toContain('Qt.resolvedUrl("manifest.json")');
  expect(widget).toContain("root.version = String(JSON.parse(text()).version");
  expect(panel).toContain("readonly property string version:");
  expect(panel).not.toContain("text: root.version");
});

// Invariant: A release bumps three files. If one is missed the badge lies, or the
// changelog does — so CI refuses the drift instead of a reader finding it.
test("manifest, README badge and CHANGELOG agree on the released version", () => {
  const manifest = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8")).version as string;
  const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
  const changelog = readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf8");
  expect(manifest).toMatch(/^\d+\.\d+\.\d+$/);
  expect(readme).toContain(`badge/version-${manifest}-`);
  const released = /^## (\d+\.\d+\.\d+)\b/m.exec(changelog);
  expect(released?.[1]).toBe(manifest);
});

// Invariant: Omarchy's daemon persists every DISPLAYED toast body to disk; the transient
// hint only governs DND-silenced ones (Service.qml, its own comment). So the
// digits never go in a body, and a message that carries a code gets no
// ordinary preview toast either.
test("a security code is never put in a notification body", () => {
  const note = widget.slice(widget.indexOf("function noteCode("), widget.indexOf("function noteCode(") + 1400);
  expect(note).not.toContain("pendingCode.code +");
  expect(note).toContain('"Click to copy');
  expect(widget).toContain("codeKeys[String(t.chat)");
});

// Invariant: Clicking a toast copies the code THAT toast showed, not whatever arrived since.
test("the clicked toast copies its own code", () => {
  expect(widget).toContain("root.copyCode(notifyProc.toastCode)");
  expect(widget).toContain("copyValue = String(code || pendingCode.code)");
});

// Invariant: A follower bar must never start a collector of its own.
test("follower bars forward right/middle clicks to the leader", () => {
  expect(widget).toContain('code === Qt.RightButton ? "read" : "refresh"');
});

// Invariant: A URL out of a message is message content: stdin to the preview fetcher, never argv.
test("link preview URLs never ride argv", () => {
  expect(panel).toContain('["bun", root.previewScript, "--stdin"]');
  expect(panel).toContain("previewProc.startWithInput(previewProc.url)");
  expect(panel).not.toContain("root.previewScript, previewProc.url]");
});

// Invariant: A conversation is read only after a snapshot RENDERED, and only through
// the newest ts in that snapshot — never the sidebar's (Astra A#2, A#3).
test("the poller skips an empty snapshot and preserves a newer unread", () => {
  const methods = service.slice(service.indexOf("function markThreadRead"), service.indexOf("  Process {\n    id: collector"));
  const host = new Function("snapshot", `
    var popout = snapshot, threads = [{chat: "fixture", last_ts: "later", unread: 1}]
    var unread = 1, windowLoader = {}, refreshes = []
    function noteLocalRead() {}
    function countUnreadThreads(list) { return list[0].unread }
    function refresh(...args) { refreshes.push(args) }
    ${methods}
    return {activeReadChat, markThreadRead, refreshes, unreadCount: () => unread}
  `)({opened: true, inThread: true, active: {chat: "fixture"}, rendered: true, seenTs: ""});
  expect(host.activeReadChat()).toBe("");
  host.markThreadRead("fixture", "");
  expect(host.refreshes).toEqual([]);
  host.markThreadRead("fixture", "early");
  expect(host.unreadCount()).toBe(1);
  expect(host.refreshes).toEqual([[true, false, "fixture", "early"]]);
  host.markThreadRead("fixture", "later");
  expect(host.unreadCount()).toBe(0);
});

test("reads require a rendered snapshot and carry its own timestamp", () => {
  expect(panel).toContain('readonly property bool rendered: threadState === "ready"');
  expect(panel).toContain("function onFrameSwapped()");
  expect(qmlFunction("finishSnapshot")).toContain("!readBoundaryVisible(seen)");
  expect(widget).toContain("s.rendered === true");
  expect(widget).toContain('return s ? String(s.seenTs || "") : ""');
  expect(widget).toContain("function markThreadRead(chat, seen)");
  for (const src of [panelHostFile, window]) {
    expect(src).toContain("readonly property bool rendered: view.rendered");
    expect(src).toContain("readonly property string seenTs: view.seenTs");
  }
});

// Algorithm: The app window counts as focused only when the active toplevel IS it.
test("window focus is an exact title match, not a prefix", () => {
  expect(window).toContain('String(Hyprland.activeToplevel.title || "") === win.title');
  expect(window).not.toContain('.indexOf("Blip") === 0');
});

// Invariant: Esc over the share sheet closes the sheet; a stale search never stays clickable;
// a long sender name never widens the delegate.
test("share-sheet Escape, search generations, bounded sender labels", () => {
  // Invariant: Astra A#7: the share sheet must close before back() (which would clear the
  // draft under it). #39 adds the bubble selection as a middle step.
  expect(panel).toContain('Keys.onEscapePressed: if (root.shareUrl !== "") root.closeShare(); else if (root.bubbleCursor >= 0) root.leaveBubbles(); else root.back()');
  expect(panel).toContain("if (q !== newQueryRan) { newResults = []; newCursor = 0 }");
  expect(panel.split("Layout.maximumWidth: Math.max(1, bubbleRow.width - Style.space(40))").length - 1).toBe(2);
  expect(widget).toContain('return "code expired"');
});

// Invariant: A search query is message text the moment a sentence is pasted in.
test("search queries never ride argv", () => {
  expect(panel).toContain('["bun", root.searchScript, "--stdin", "40"]');
  expect(panel).toContain("searchProc.startWithInput(JSON.stringify({ query: query, threads:");
});

// Invariant: The pinned avatar sits in a ColumnLayout, which sizes it from Layout hints;
// a width: binding there is overridden by the layout's first measurement.
test("pinned avatars size through Layout hints, not width bindings", () => {
  const start = panel.indexOf("id: pinnedAvatar");
  expect(start).toBeGreaterThan(-1);
  const avatar = panel.slice(start, panel.indexOf("radius: width / 2", start));
  expect(avatar).toContain("readonly property real avatarSize: Math.min(88, Math.max(56,");
  expect(avatar).toContain("implicitWidth: avatarSize");
  expect(avatar).toContain("implicitHeight: avatarSize");
  expect(avatar).toContain("Layout.preferredWidth: avatarSize");
  expect(avatar).not.toContain("pinnedGrid.width");
  expect(avatar).toContain("Layout.preferredHeight: avatarSize");
  expect(avatar).not.toContain(" width: Math.min(88");
});

// Invariant: Drafts: text typed but not sent is kept per conversation across a thread
// switch, shared by the panel and the app window, in memory only — never on
// disk (the "message text never lands on disk" invariant).
describe("per-conversation drafts", () => {
  test("the host owns one draft map for both surfaces", () => {
    expect(widget).toContain("property var draftCache: ({})");
    expect(panel).toContain("readonly property var drafts: hostWidget ? hostWidget.draftCache : ({})");
  });

  test("every edit is kept under the open chat and restored on open", () => {
    expect(panel).toContain("if (root.active) root.drafts[String(root.active.chat)] = text");
    expect(panel).toContain('composeField.text = drafts[String(t.chat)] || ""');
  });

  test("drafts never touch disk", () => {
    expect(panel).not.toContain("drafts.json");
    expect(widget).not.toContain("drafts.json");
  });
  });

// Invariant: Enter on a selected link bubble opens the share sheet, never the browser
// directly; the sheet takes the keyboard, and its keys run before send().
test("a selected link opens the share sheet, and the sheet has keys", () => {
  expect(qmlFunction("openBubble")).not.toContain("openLink(u)");
  expect(qmlFunction("shareKey")).toContain("var acts = [shareOpen, shareCopy, shareSend]");
  expect(qmlFunction("shareKey")).toContain("if (key === Qt.Key_Return || key === Qt.Key_Enter) { acts[shareCursor](); return true }");
  // Invariant: A sheet that opened by itself (sent / arrived / IPC) keeps Enter and digits
  // with the draft for a short grace: a link landing as Enter is pressed to
  // send must not be opened by that Enter.
  expect(qmlFunction("shareKey")).toContain("if (Date.now() < shareKeysFrom) return false");
  expect(qmlFunction("openShare")).toContain("shareKeysFrom = Date.now() + (auto === true ? 700 : 0)");
  expect(panel).toContain("root.openShare(sentUrls, true)");
  expect(qmlFunction("shareLink")).toContain("openShare(u, true)");
  const compose = panel.slice(panel.indexOf("id: composeField"));
  expect(compose.indexOf("if (root.shareKey(event.key)) { event.accepted = true; return }")).toBeLessThan(compose.indexOf("root.send()"));
  expect(compose).toContain('Keys.onEscapePressed: if (root.shareUrl !== "") root.closeShare(); else if (root.bubbleCursor >= 0)');
});

// Invariant: A message with several links: Enter offers them all in the sheet, ←/→ step,
// and the keyboard finds exactly the links linkify() anchors for the mouse.
test("the share sheet steps through a message's links", () => {
  expect(qmlFunction("openBubble")).toContain("var urls = allUrls(b.text)");
  expect(qmlFunction("openBubble")).toContain("openShare(urls, false)");
  expect(qmlFunction("allUrls")).toContain('if (/^www\\./i.test(u)) u = "https://" + u');
  expect(qmlFunction("shareKey")).toContain("if ((key === Qt.Key_Left || key === Qt.Key_Right) && shareUrls.length > 1) { shareStep(key === Qt.Key_Right ? 1 : -1); return true }");
  expect(panel).toContain('" of " + root.shareUrls.length');
  // Invariant: The sheet's taps stop in the sheet: an exclusive grab on press, or the
  // row, bubble or link underneath would act on the same click.
  const sheet = panel.slice(panel.indexOf("id: shareSheet"), panel.indexOf("id: shareSheet") + 6000);
  expect(sheet).toContain("TapHandler { gesturePolicy: TapHandler.ReleaseWithinBounds; onTapped: root.closeShare() }");
  expect(sheet).not.toMatch(/TapHandler \{ onTapped:/);
  // Invariant: The QR box keeps its place while a code is being made, so stepping links
  // swaps the image instead of collapsing and re-growing the card.
  expect(sheet).toContain('visible: root.shareQr !== "" || qrProc.running');
  expect(qmlFunction("showShareUrl")).toContain('shareQr = ""');
});


test("a thread response taken before a local send or failure cannot replace bubbles", () => {
  const start = panel.indexOf("onStreamFinished: {", panel.indexOf("id: threadProc"));
  const brace = panel.indexOf("{", start);
  let depth = 1, end = brace + 1;
  for (; depth && end < panel.length; end++) {
    if (panel[end] === "{") depth++;
    if (panel[end] === "}") depth--;
  }
  const bubbles = [{text: "new local send"}];
  const requested: string[] = [];
  const root = {surfaceOpen:true, inThread:true, active:{chat:"+15551234567"},
    threadRunningChat:"+15551234567", threadPendingRevision:1, pendingRevision:2,
    bubbles, loading:true, requestThreadLoad:(chat:string) => requested.push(chat)};
  new Function("root", panel.slice(brace + 1, end - 1))(root);
  expect(root.bubbles).toBe(bubbles);
  expect(requested).toEqual(["+15551234567"]);
});
 test("Ctrl+number shortcuts use pin order and remain available in editors", () => {
   const source = readFileSync(new URL("./PinnedShortcuts.qml", import.meta.url), "utf8");
   expect(source).toContain('sequence: "Ctrl+" + (index + 1)');
   expect(source).toContain('context: Qt.WindowShortcut');
   expect(source).toContain('model: 9');
   expect(source).toContain('if (thread) root.chosen(thread)');
   expect(panel).toContain('pins: root.pinnedThreads');
   expect(panel).toContain('active: root.surfaceOpen && !root.contactsOpen && root.shareUrl === ""');
   expect(panel).toContain('String(root.active.chat) === String(thread.chat)) root.focusDefault()');
 });
// Invariant: A picture-only message has no text bubble, so its tapback pill must live on
// the picture (or file chip) itself, through the one shared TapbackPill.
test("tapbacks on picture-only messages get a pill on the picture", () => {
  expect(panel).toContain("component TapbackPill: Rectangle {");
  expect(panel.split("TapbackPill {").length - 1).toBe(3);   // text bubble, picture, file chip
  expect(panel).toContain('readonly property bool pillHere: index === 0 && String(bubbleRow.modelData.text || "") === ""');
  expect(panel).toContain("+ (pillHere ? Style.space(12) : 0)");
});
 test("composer boundary arrows use visual lines and preserve modified keys", () => {
   const source = readFileSync(new URL("./ComposerInput.qml", import.meta.url), "utf8");
   const body = source.split("function moveAtBoundary(key, modifiers) {")[1]!.split("\n  }")[0]!;
   const run = new Function("key", "modifiers", "Qt", "text", "cursorRectangle", "positionToRectangle", "cursorPosition", body + "; return false");
   const qt = {NoModifier:0,Key_Up:1,Key_Down:2};
   const rect = (p:number) => ({y:p === 0 ? 0 : 40});
   expect(run(1,0,qt,"sample",{y:0},rect,3)).toBe(true);
   expect(run(2,0,qt,"sample",{y:40},rect,3)).toBe(true);
   expect(run(1,0,qt,"sample",{y:20},rect,3)).toBe(false);
   expect(run(2,0,qt,"sample",{y:20},rect,3)).toBe(false);
   expect(run(1,1,qt,"sample",{y:0},rect,3)).toBe(false);
   expect(run(99,0,qt,"sample",{y:0},rect,3)).toBe(false);
 });

describe("person-folded conversations in the renderer", () => {
  test("the sidebar labels rows that span messengers, and only those", () => {
    const start = panel.indexOf("A person-folded row spans messengers");
    expect(start).toBeGreaterThan(0);
    const block = panel.slice(start, panel.indexOf("}", panel.indexOf("join(\" · \")", start)));
    expect(block).toContain("modelData.services");
    expect(block).toContain('visible: (modelData.services || []).length >= 2');
  });

  test("replies target the channel the conversation is on, guarded to a member", () => {
    const fn = qmlFunction("sendTargetChat");
    expect(fn).toContain("members.indexOf(origin) >= 0");
    expect(fn).toContain("return canonical");
    const send = qmlFunction("send");
    expect(send).toContain("root.sendTargetChat()");
    // Invariant: Bookkeeping keeps the canonical id — pending resolution and reload
    // guards are unchanged by the fold.
    expect(send).toContain("var chat = String(root.active.chat)");
    expect(send).toContain("outbox.enqueue({owner: root, chat: chat,");
  });

  test("member ids resolve to the folded row: toasts, goto, and the app window", () => {
    const show = widget.slice(widget.indexOf("function show(chat)"), widget.indexOf("Only a FULL number"));
    expect(show).toContain("threads[k].aliases");
    const wgoto = widget.slice(widget.indexOf("function windowgoto"), widget.indexOf('return "unknown chat"'));
    expect(wgoto).toContain(".aliases");
    const hit = qmlFunction("openSearchHit");
    expect(hit).toContain("threads[j].aliases");
  });
});

test("shallow polls prune muted rows from deepThreads and config edits trigger a deep refresh", () => {
  expect(widget).toContain("function dropMutedThreads(threads, muted)");
  expect(widget).toContain("root.deepThreads = root.dropMutedThreads(root.deepThreads, d.muted)");
  expect(widget).toContain("id: mutelistFile");
  expect(widget).toContain('path: root.home + "/.config/blip/mutelist.json"');
  // Invariant: The service is the single poller, so config edits always re-deep it —
  // no leader gate left over from the per-screen bar-widget days (C-006).
  expect(widget).toContain("onFileChanged: if (root.deepThreads.length > 0) root.refresh(true, false)");
});
