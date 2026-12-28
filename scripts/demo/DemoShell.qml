import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons

// Invariant: Launch through blip-shots so the collector uses the fixture bridge and a private home.
ShellRoot {
  id: shell

  QtObject {
    id: host
    property var threads: []
    property bool online: true
    property int unread: 0
    property bool healthy: true
    property string lastError: ""
    property var draftCache: ({})
    property var fileDraftCache: ({})
    readonly property Outbox outbox: Outbox {}
    property string version: ""
    property string timeFormat: Quickshell.env("BLIP_DEMO_TIME_FORMAT") || "h:mm AP"
    property string dateFormat: Quickshell.env("BLIP_DEMO_DATE_FORMAT") || "MMM d"
    property string dateFormatWithYear: Quickshell.env("BLIP_DEMO_DATE_FORMAT_WITH_YEAR") || "MMM d, yyyy"
    function refresh(deep, markRead, readChat, seen) { collector.reload() }
    function markAllRead() { }
    function markThreadRead(chat) { }
    function showApp() { }
  }

  FileView {
    path: Qt.resolvedUrl("manifest.json").toString().replace(/^file:\/\//, "")
    onLoaded: { try { host.version = String(JSON.parse(text()).version || "") } catch (e) { host.version = "" } }
  }

  Process {
    id: collector
    property string script: Qt.resolvedUrl("collector.ts").toString().replace(/^file:\/\//, "")
    command: ["bun", script, "--deep"]
    running: true
    function reload() { if (!running) running = true }
    stdout: StdioCollector {
      onStreamFinished: {
        try {
          var d = JSON.parse(text.trim())
          if (d.ok === true) {
            host.threads = Array.isArray(d.threads) ? d.threads : []
            // FORK: badge counts conversations, mirroring BarWidget.
            var n = 0
            for (var i = 0; i < host.threads.length; i++) if ((Number(host.threads[i].unread) || 0) > 0) n++
            host.unread = n
            host.online = true
          }
        } catch (e) { console.log("demo collector: " + e) }
      }
    }
  }

  // Invariant: The screenshot crop requires a fixed layer surface above other panels.
  PanelWindow {
    id: win
    color: "transparent"
    WlrLayershell.layer: WlrLayer.Overlay
    WlrLayershell.namespace: "blip-demo"
    exclusionMode: ExclusionMode.Ignore
    anchors { top: true; left: true }
    margins { top: win.originY; left: win.originX }
    readonly property int originX: 220
    readonly property int originY: 140
    /** narrow = the bar popout (one column); wide = the app window (two). */
    property bool narrow: false
    implicitWidth: narrow ? 560 : 1120
    implicitHeight: 760
    visible: true

    Rectangle {
      anchors.fill: parent
      color: Commons.Color.background
      radius: Style.space(12)

    BlipView {
      id: view
      anchors.fill: parent
      anchors.margins: Style.space(14)
      hostWidget: host
      surfaceOpen: true
      readActive: false          // a screenshot must never move a read mark
      splitView: !win.narrow
      foreground: Commons.Color.foreground
      urgent: Commons.Color.urgent
      themeFont: Style.font.family
    }

    }

    // Drive the shot from outside: `qs -p <demo shell> ipc call demo open <chat>`
    IpcHandler {
      target: "demo"
      function open(chat: string): string {
        for (var i = 0; i < host.threads.length; i++) {
          if (String(host.threads[i].chat) === chat) { view.openThread(host.threads[i]); return "opened" }
        }
        return "unknown chat"
      }
      function list(): string { view.resetToList(); return "list" }
      function mode(m: string): string { win.narrow = (m === "narrow"); return m }
      function share(url: string): string { return view.shareLink(url) }
      function threads(): string { return String(host.threads.length) }
    }
  }
}
