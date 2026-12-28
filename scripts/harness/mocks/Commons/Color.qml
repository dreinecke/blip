pragma Singleton
import QtQuick
// C-009 mock: the real Omarchy theme's base palette values.
QtObject {
  readonly property var shellValues: ({})
  readonly property var tooltip: ({text: foreground, background: background, border: foreground})
  property color foreground: "#cacccc"
  property color background: "#101315"
  property color accent: "#cacccc"
  property color urgent: "#a55555"
}
