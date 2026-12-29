# The app window, scrolling and pictures

Read this before you change the app window, the scrolling of a conversation, text selection or how pictures are shown.

- **The conversation Flickable is `interactive: false`.** An interactive
  Flickable grabs every drag, and drag IS text selection in a bubble; a
  slightly-moving click on a link became a flick. Wheel scrolling never
  needed it (next invariant). Ctrl+C in a bubble goes through `wl-copy`.
- **Wheel scrolling = `MouseArea.onWheel`, direct 1:1, and INSTRUMENT before
  tuning.** A `WheelHandler` on the Flickable received ZERO events on this
  stack (proved by logging after four "fixes" that were placebos — the
  Flickable's native decaying kinetic path was doing the scrolling the whole
  time). Omarchy's own panels use `MouseArea.onWheel`; so does Blip now.
  Never animate wheel scroll (two schemes collapsed under MX Master hi-res
  event floods). Two other scroll killers, both fixed and both invisible
  without logging: async image growth ABOVE the viewport cancels wheel motion
  (chipRow compensates contentY by its own height delta), and model
  reassignment rebuilds Repeaters and resets scroll (skip identical
  assignments; restore contentY after a list rebuild). Every writer of the
  conversation's `contentY` — wheel, arrows, paging, Esc — goes through
  `scrollConversation()`, the one owner of the bottom-stick that gates the
  deferred push reload.
- **The app window is RECREATED on show, never re-mapped.** Quickshell does
  not re-map a `FloatingWindow` after `visible` has been false once: the
  property flips true, no client appears (SUPER+M "did nothing", 1.8.3).
  BarWidget's `ensureWindow()`/`hideWindow()` toggle the Loader's `active`;
  BlipWindow persists size + was-open in `~/.local/state/blip/window.json`
  and restores on creation. Do not "simplify" this back to `visible`.
- **After an Omarchy plugin HOT-RELOAD, `qs ipc` keeps serving the OLD
  BarWidget.** Proved 2026-08-31 with a build tag (A after reload to B; C
  after D): the destroyed widget's IpcHandler stays bound to the target,
  its child objects (Process, Timers) are dead, its window state drifts —
  "SUPER+M does nothing" after every plugin update. `ipc.enabled=false` in
  onDestruction does NOT release it; only omarchy-restart-shell does.
  Therefore: the SUPER+M bind decides from Hyprland's real client list
  (focused → hl.dsp.window.close, elsewhere → hl.dsp.focus, none → ipc
  `app`), `ensureWindow()` RECREATES a hidden window (Quickshell never
  re-maps one), and focus is fired via `Quickshell.execDetached` — a
  `Process` silently ignores `running=true` on the zombie. Deploy with a
  restart, never rely on hot-reload for anything IPC.
- **EXIF orientation is baked at fetch time, and every `Image` sets
  `autoTransform: true`.** iPhone photos carry rotation as an EXIF tag;
  `sips` preserves it when converting HEIC, Qt ignores it by default, and imv
  (Omarchy's default viewer, what `xdg-open` launches) ignores it always —
  a portrait photo rendered on its side in both places (4032×3024 pixels
  tagged "Rotate 90 CW"). `fetch.ts` rotates the JPEG losslessly with
  `jpegtran -copy icc` (libjpeg-turbo, a hard dependency of Qt) before
  caching, dropping the EXIF block so nothing double-rotates; the QML flag
  covers files cached before that, and the fall-back when jpegtran fails.
  Never move this to the Mac side: `sips` cannot auto-orient.
- **Never let one delegate's implicit width exceed the panel.** A single
  RowLayout of N attachment chips summed implicit widths and silently
  stretched the whole conversation column to 2× panel width — every
  right-aligned element rendered off-panel, invisible, with no QML warning.
  Attachment chips are one per row for this reason. Debug trick: log
  `bubbleRow.width` per delegate; 1136 in a 560 panel = this bug.
