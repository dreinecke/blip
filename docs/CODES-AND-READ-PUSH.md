# Security codes and telling the Mac what was read

Read this before you change what happens with a security code, or when the Mac hears that a conversation was read.

- **A security code lives five minutes in BarWidget memory, nowhere else.**
  `selectCodes()` (collector) spots it; `noteCode()` holds the newest and
  toasts THAT A CODE ARRIVED — never the digits. Omarchy's daemon persists
  every displayed toast's body to `~/.local/state/omarchy/notifications/
  history/`; its `transient` hint only decides whether a DND-silenced one is
  recorded (Service.qml says so itself). 2.3.3 put the code in the body on
  the strength of that hint and was wrong. The message's ordinary preview
  toast is dropped for the same reason;
  `copycode` hands it to wl-copy via an env var and stdin, `typecode` sends
  it to the focused window as `send_key_state` events over Hyprland's socket.
  Never argv. NEVER wtype for this: Hyprland merges a virtual keyboard's keys
  with the physical modifiers still held from the hotkey, and the digits
  fired Super+Shift+<digit> binds (found the hard way, 2026-09-04). Never a
  group, never the self-thread, once per message through the `code:` ring.
- **A per-thread read push fires on the TRANSITION, not on the poll.** Every
  poll while a thread is open carries its `readChat` (that is what stops a
  message landing in the open conversation from flashing unread), so
  `pushReadArgs` gates `--chat` on `clearedUnread` — did THIS run turn unread
  into read? Without it the Mac was told once per poll, and each telling opens
  the conversation there, because aiming Messages' menu at one chat means
  opening it: five ssh round trips a minute, four of them "nothing unread"
  (measured 2026-09-08). Consequence to keep in mind: a conversation Blip
  already considers read but Apple still counts unread is never pushed
  per-thread; `--all` is what clears those. `push_read` defaults to `all`,
  which pushes ONLY on the mark-all gesture — reading a thread then leaves the
  iPhone badge alone, which looks exactly like a broken push, so `status`
  reports the live policy as `read_push=`. The watcher field beside it is
  `watch=`; it was called `push=` until 2.4.0 and the collision sent a
  diagnosis the wrong way.
