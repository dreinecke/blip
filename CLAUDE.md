# Blip — agent notes

Blip is an Omarchy (QuickShell/QML) bar plugin that puts iMessage on Linux by
treating a Mac as the gateway. Read this before touching anything.

## Shape

```
(Mac side)    bridge/mac/           VENDORED from claude-on-mac (pin in bridge/BRIDGE-VERSION; refresh with
              imsg imsg-send        scripts/sync-bridge.sh <rev>). Installed to ~/.blip/bin on the Mac by
              contacts tcc-check    bridge/mac/install.sh. Blip is ONE source for release (Fred's rule).
              blip-dispatch         forced-command gate for ~/.ssh/blip_ed25519: only the five tools run.
                                    imsg: sqlite read of chat.db, `--rich` (tapbacks/read_at/reply_to/
                                    attachments/error), `watch`, `attachment`, `chats`; Recently Deleted hidden.
(Linux side)  bridge/linux/blip-shim installed as ~/bin/{imsg,imsg-send,contacts} by scripts/blip-setup;
                                    reads ~/.config/blip/bridge.conf (host=, remote_bin='$HOME/.blip/bin'
                                    — single-quoted, expands on the MAC). `ssh -n` preflight; exit 69 offline.
                                    Blip only ever calls ~/bin/imsg*. No hostnames in code, ever.
contact-review.ts                   bounded read-only contact broker, view models, fingerprint cache.
ContactReview.qml                   compact review and scan, opened from conversations.
collector.ts                        poll → {threads, unread, toast}. Pure functions + one spawn.
thread.ts                           one conversation → decorated bubbles. Pure + one spawn.
fetch.ts                            attachment id → ~/.cache/blip/att (0700/0600, 500MB LRU).
send-file.ts                        local file + caption → imsg-send --file-stdin --text-stdin-bytes N
                                    (caption ahead of the bytes; NO message text in argv anywhere). Resolves
                                    group guid from state; REFUSES unknown groups.
avatar.ts                           handle → ~/.cache/blip/avatars (imsg avatar; JPEG/PNG magic
                                    checked; .none negative marker; 7-day TTL).
paste.ts                            clipboard snapshot → draft image in $XDG_RUNTIME_DIR/blip or text.
BarWidget.qml                       the bar half: badge, popout, click handling. A VIEW
                                    of Service.qml — hiding the icon costs the badge,
                                    never iMessage (C-006). The leader screen's widget
                                    owns the popout and registers as panelHost; other
                                    screens render the same state and hand clicks over
                                    IPC. Clicks: left = panel · double = app ·
                                    middle = refresh · right = mark all read.
BlipView.qml                        the shared view both surfaces render: thread list (unread
                                    first then read, newest within each — FORK, Dave 2026-09-19),
                                    then an iMessage-style conversation with compose. Reads threads
                                    from the host (exactly one poller); bubble decoration is
                                    computed in thread.ts, unit-tested there.
Panel.qml                           the popout wrapper: KeyboardPanel chrome, resize grip, key
                                    catcher. Renders only.
BlipWindow.qml                      the "actual app": a Messages-style two-pane window hosting
                                    the SAME BlipView in splitView, inside the shell process (no
                                    daemon, no second collector; hostWidget injected). No
                                    PanelKeyCatcher — normal editor/Tab behaviour; Esc unwinds
                                    (thread → list, search → list) and closes only when nothing
                                    is left to unwind.
manifest.json                       plugin id nixfred.blip
```

Logic lives in TypeScript where it can be unit-tested (`bun test`). QML renders
what it is handed. Keep it that way.

## Invariants — do not break

- **Never send to a handle for a group.** A group thread's `handle` is whichever
  member spoke last. `isSendable()` tests the *chat* id; groups send
  `--chat-id <full guid>` (`any;+;<32hex>`, or `<Service>;+;chat<digits>` on
  Macs that keep one chat row per service — `imsg groups` returns ONE row per
  identifier, the newest, so an empty shell never wins; #8), DMs send `--to <chat>`.
- **The badge counts conversations, not messages** (Dave, 2026-09-19): three
  conversations of five messages each read 3.
- **The bar widget owns the shell.json format strings** and pushes them to the
  service (`formatsFromBar`), which has no bar settings of its own — both
  surfaces format alike even when the icon is hidden and only the app window
  remains.
- **Two read marks.** `watermark` = what the collector has seen (drives toasts).
  `readMark` / `readMarks[chat]` = what the user has looked at (drives the badge
  and the blue dots). Collapsing them makes the badge flash and reset.
- **Unread = BOTH sides agree** (1.3.2): Apple-side `is_read`=0 (imsg ≥1.9.0
  `read`; phone-synced via Messages in iCloud) AND newer than the local mark.
  Phone-read clears Blip within a poll; Blip-read clears locally only.
  Tapback rows and the self-thread never count (no Apple client badges them).
  chat.db carries GHOST is_read=0 rows years old — never trust is_read alone.
- **Read marks are per-chat, clamped to now, and --seen-based.** A message
  can carry a FUTURE timestamp (tz skew); a mark taken from the global max
  once suppressed unrelated threads until "tomorrow". The panel passes the
  newest VISIBLE ts (`--seen`) so mid-round-trip arrivals stay unread.
- **Reads are optimistic-with-suppression.** Persistent read state moves only
  via collector runs (~1 s), so BarWidget applies reads to the local model
  IMMEDIATELY and remembers them in `localReads[chat]` (thread last_ts at
  read time, 60 s TTL). Every collector result is filtered through that
  ledger — a poll in flight when the user opened a thread must not resurrect
  the dot for one round-trip. A chat only shows unread again when a NEWER
  inbound exists. Refreshes carry `activeReadChat()` so a message landing in
  the conversation being READ is counted read in the same run — never
  flashed. Same-chat read refreshes coalesce in the queue.
- **Sends are optimistic.** `send()` draws the bubble (`pending: true`,
  "Sending…") and clears the field BEFORE imsg-send runs; text sends queue.
  `pendingSends` (BarWidget memory, never disk) rides every thread reload on
  stdin (`--pending-stdin`) and `withPendingSends()` in thread.ts keeps each
  bubble until a real from-me row with the same text lands, resolving one
  send per row. The read watermark (`--seen`) skips pending bubbles: their ts
  is THIS machine's clock. A failed send retains its bubble with a failure reason in memory. Never go back to "wait 1.5 s, then reload".
- **A peeked thread is not read.** In the window, the sidebar cursor resting on
  a row shows that thread (`peeking`); focus stays in the list and neither
  read path fires — `markRead()` in BlipView (the only caller of the host's
  `markThreadRead`) and `readingSurface()` in BarWidget both check it. Focus
  entering the compose field (Enter, click, typing) is the commit. Split view
  only.
- **Unread is ledger-backed.** `unreadCounts` and `unreadOldest` persist per-chat
  metadata without message bodies. Catch-up fetches cover new arrivals and the
  oldest outstanding unread so deletions are reconciled; never derive the total
  badge solely from the preview window.
- **Dedupe the self-thread before counting.** A message you send yourself lands
  twice (`from_me` true and false, same ts+text). `dedupeSelfEcho()` runs before
  `buildThreads()` and before `decorate()`.
- **`PanelKeyCatcher` eats keys before focused children.** Any editor that
  should receive typing must be covered by its `blocked:` binding.
- **Message text never rides argv, on either machine.** Text: `--text-stdin`.
  Caption + file: `--text-stdin-bytes N` ahead of the bytes, and BlipView
  hands send-file.ts the caption via `--caption-stdin`. `--file-bytes N`
  makes the Mac refuse a short stream. `--keep-dashes` always (imsg-send's
  dash scrubbing is a claude-on-mac house rule, not Blip's).
- **`tcc-check` is not reachable through the confined key** (it drives four
  other apps' Automation prompts); `blip-check` is what the wizard runs.
  **Never cut a consent-triggering probe short.** macOS gives the Automation
  Allow prompt ~2 minutes; a prompt nobody answers is recorded in TCC as a
  DENIAL (`auth_value 0, auth_reason 9` = Prompt Timeout), and on macOS 26 the
  Settings switch for that record may refuse to turn on (#36, 26.5.2 and
  26.6.2). `blip-check` waits 150 s and warns first; `blip-setup` sends the
  user to the Mac's screen before the check. Recovery: `tccutil reset
  AppleEvents` (Apple's tool, SIP intact; it clears every app's Automation
  grants — a path-identified client like sshd-keygen-wrapper cannot be reset
  alone), then re-run and click Allow in time.
- **Cache file extensions follow the gated MIME**, never the sender's name —
  `xdg-open` dispatches on extension (war room #49).
- **Pass `--` before message text** to `notify-send`. Two documented argv
  exceptions: a toast's preview (the daemon's API) and a link the user CLICKS
  (`xdg-open` and the browser take it as an argument; nothing else opens one).
- **A security code lives five minutes in BarWidget memory, nowhere else.** No toast shows its
  digits, it never rides argv, and it is never typed with wtype ([why](docs/CODES-AND-READ-PUSH.md)).
- **A per-thread read push fires on the TRANSITION, not on the poll**, or the Mac opens the
  conversation once per poll ([the rules](docs/CODES-AND-READ-PUSH.md)).
- **No message content in state.json.** `~/.local/state/blip/state.json` holds
  timestamps, counts, opaque SHA-256 toast keys, self-chat ids, and group
  metadata. It is atomic and `0600`; no message bodies are allowed. EXCEPTION
  (Fred, 2026-08-31): fetched MEDIA caches as plain files in
  `~/.cache/blip/att` (0700/0600, 500 MB LRU) — the Linux box's disk is LUKS-encrypted
  at rest. Message text still never lands on disk — unsent drafts included:
  `BarWidget.draftCache` keeps them in memory only, so a shell restart drops
  them by design; do not persist them. `push-read.log` beside state.json
  records each read-push's exit code and `imsg-read`'s status line — never
  content.
- **The Linux shims' ssh preflight must use `ssh -n`.** A bare
  `ssh <mac> true` connectivity probe EATS STDIN, which silently empties
  `imsg-send --file-stdin` payloads. Fixed 2026-08-31.
- **`bridge.conf` is data, never `source`d.** The shim parses four keys and
  validates them; keep it that way (audit #7). `automation=on` is what lets
  `qs ipc … goto/compose/bubbles` work — off, they return a refusal string.
- **Opening a link = `xdg-open` THEN focus the browser window.** Omarchy runs
  `focus_on_activate=false`, so a new tab in a browser on another workspace
  is invisible; `openLink()` finds the default handler's window by class and
  `hl.dsp.focus`es it. Verified 2.1.4 with journald breadcrumbs: taps and
  xdg-open were working the whole time — the tab was on workspace 3.
- **Only media/pdf/text mimes reach `xdg-open`** (`openableMime`). Anything
  else is saved and named, never launched (audit #10).
- **One person lives in several Contacts sources**, and that is not ambiguity. Sources are ranked,
  never counted, and phone numbers match the way Contacts matches them ([the rules](docs/CONTACTS.md)).
- **Contact review is read-only and separate from configuration** ([what may cross to the Mac](docs/CONTACTS.md)).
- **Configuration is `bridge.conf` keys, not a settings system.** Blip has one
  config file (`~/.config/blip/bridge.conf`, parsed not sourced) carrying
  `host`, `remote_bin`, `automation`, `ui_font_size`, `ui_font_theme`,
  `link_previews`, `push_read`, `hide_spam`, `hide_unknown`, `spam_keywords`, plus the mute list. Anything worth configuring
  becomes another key. Settled 2026-09-04 against PR #21, which proposed a
  `preferences.json` with eleven knobs and a ~1300-line settings panel: it was
  careful work (atomic, 0600, ownership and size validated) and was still the
  wrong shape. Blip inherits Omarchy's theme (foreground, background, font)
  and aims at ONE opinionated iMessage look — the accent is NOT the theme's:
  bubbles and the bar icon's unread dot are iMessage blue `#0a84ff` on every
  theme, white text on the bubbles (Fred, 2026-09-04: "Blue Bubbles"); a second config system with per-user bubble colors, density,
  avatar size and corner scale multiplies the states every layout bug can hide
  in. The concrete warning: that PR defaulted `hideShortCodeConversations` to
  true, which would have silently hidden the GA Power SMS from 99123 that took
  a day to make arrive at all. A default that hides messages is not a
  preference.
- **An iMessage-app card is text, in the payload, not in the text column.**
  Ask to Buy, Fitness sharing, Find My and friends store U+FFFD as the message
  text and an MSMessage archive in `payload_data`; `ldtext` there is the
  sentence Messages itself shows when it cannot render the app, then the
  caption, then the app name (`_app_card_text`). Link cards are the one
  balloon that is not an app; they stay links.
- **A read of a canonical conversation covers its aliases.** The unread
  ledger counts on ORIGINAL chat keys and `foldChatRecord` merges afterwards,
  so `--read <canonical>` also marks every alias (`aliasesOf`), or an alias's
  unread survives the read and reappears under the conversation just read.
  Likewise `thread.ts` keeps every group row the bridge returns for a
  `thread --chat` — the bridge scoped it to the cluster, and the alias rows
  keep their own ids (9 rows from the Mac, 6 bubbles shown, until 2.3.4).
- **Pins and merged 1:1s use the whole conversation cluster.** A re-keyed
  group's pin stays on a retired row's `group_id`; matching only the live
  row drops it from Favorites. Messages also merges a phone SMS row with an
  email iMessage row under one `group_id` while keeping two chat_identifiers.
  `_group_cluster_map` folds those like re-keyed groups, `pin_order_for`
  sees every id in the cluster, and `selectThread` keeps alias DM rows the
  way it already keeps group alias rows.
- **`chat:null` exists.** Use `chatKey()`; never `String(m.chat)`. A row with
  neither chat nor handle is a leftover of a deleted conversation (iCloud keeps
  the row, the chat and the join are gone); `fetchMessages` drops it
  (`hasIdentity`), or it becomes a nameless, unopenable thread. Rows with a
  handle stay — some SMS senders only ever exist that way.
- **Group ids come in two shapes**: 32 hex, or `chat<digits>`. `isGroupChat()` is
  "not a phone/email" — never a positive regex on one shape.
- **An unsend is not an edit, and on macOS 26 it never sets `date_retracted`.**
  Undo Send stamps `date_edited`, clears the body, and records the withdrawn
  parts as `rp` in `message_summary_info`; a real edit carries `ec` and keeps
  its body. `_edit_flags` reads both, retracted wins, so the tombstone shows
  instead of an empty bubble marked "Edited". In the SELF-THREAD an unsend
  withdraws only the sent copy and the echo keeps its text — the echo shape
  inverted — so `dedupeSelfEcho` keeps the retracted outbound row and drops
  the echo, instead of the other way round.
- **Deleted messages stay in chat.db for 30 days** (`chat_recoverable_message_join`).
  claude-on-mac's `imsg` hides them (1.4.0+); Blip assumes that.
- **Announcements are not messages.** Joins, leaves, renames and location-sharing
  notices share the message table with `item_type != 0`, and Apple never marks
  them read. `imsg` hides them at the source; let one through and it is an
  empty bubble that counts as unread forever. Group names still come from
  rename rows (`cmd_groups` reads the raw table).
- **The conversation Flickable is `interactive: false`**, because a drag is text selection. Every writer
  of its `contentY` goes through `scrollConversation()`, and wheel scrolling is `MouseArea.onWheel`, never
  animated ([what was tried](docs/WINDOW.md)).
- **The app window is RECREATED on show, never re-mapped.** Do not "simplify" this back to `visible`
  ([why](docs/WINDOW.md)).
- **After an Omarchy plugin HOT-RELOAD, `qs ipc` keeps serving the OLD BarWidget.** Deploy with a restart,
  never rely on hot-reload for anything IPC ([what stays behind](docs/WINDOW.md)).
- **EXIF orientation is baked at fetch time on Linux, and every `Image` sets `autoTransform: true`**
  ([why](docs/WINDOW.md)).
- **Never let one delegate's implicit width exceed the panel** ([how it shows](docs/WINDOW.md)).

## Working on it

```
bun test                                   # 90+ tests, ~40 ms
bun collector.ts --deep | jq .unread       # live against the Mac
bun thread.ts <chat-id> 40 | jq .bubbles   # one conversation
# FORK (Dave, 2026-09-21): deploy is push, not cp. The plugin directory is a
# git checkout of dreinecke/blip, and blip-auto-update-watch (a systemd user
# unit) pulls origin/main and restarts the shell on every screen unlock —
# restarting the shell while the screen is LOCKED unlocks the machine
# (Quickshell draws the lock), which is why unlock is the only safe trigger.
# After pushing: unlock, or run ~/.local/bin/blip-auto-update by hand. A
# cp into the plugin dir still works mid-session but leaves the tree dirty;
# the updater realigns it after the push lands, and SKIPS (with a line in
# ~/.local/state/blip/update.log) while the cp'd bytes are not on origin.
# A restart ALWAYS follows a runtime-file change — hot-reload leaves IPC on
# a zombie (see below).
# MANDATORY after every deploy — a QML syntax error kills BOTH surfaces silently (2.1.4 shipped one):
qs log /run/user/1000/quickshell/by-id/$(basename $(readlink /run/user/1000/quickshell/by-pid/$(pgrep -x quickshell)))/log.qslog -t 400 | grep -iE 'nixfred.blip.*(error|warn|unavailable|token)'
qs -p /usr/share/omarchy/shell ipc call nixfred.blip open   # and LOOK at it (grim)
qs -p /usr/share/omarchy/shell ipc call nixfred.blip status
qs -p /usr/share/omarchy/shell ipc call nixfred.blip goto 15550100001   # bare digits: qs rejects a leading "+"
```

IPC function names must not collide with `qs ipc` subcommands (`show` did).

## Verifying UI changes

Screenshot it: `grim -g "1300,40 620x860" out.png` with the panel open, then
look at the image. QML has no unit tests; every layout bug so far was found
that way, not by reading code.

Never inject keystrokes (`wtype`) unless the panel is confirmed open — they go
to whatever has focus otherwise.

## Things that are not possible

- Tapbacks, edits, typing indicators out. Needs SIP-off code injection; rejected.
- Selecting a GROUP on the Mac from Linux. `imessage://` addresses a handle;
  a group's `chat<digits>` id has no URL form. So per-conversation read-push
  is DMs only; groups clear through `--all`. NOT closed for good: Bluetooth MAP
  marks a message read by setting `Read` on an `org.bluez.obex.Message1`
  object, which needs no Mac and no URL, and might cover groups. Untested here
  — dex's Realtek radio will not stay up long enough to pair (ROADMAP, Prior
  art, 2026-09-09). Do not lift BlueFerry's code to try it: it is GPL and Blip
  is MIT.

## Things that ARE possible (verified)

- **Marking read ON THE MAC** (2026-09-03, macOS 26.6). The old note said this
  was impossible because `open imessage://<handle>` does not flip `is_read` —
  true, and still true. But Messages has a **Conversation ▸ Mark All as Read**
  menu item, and a menu item is scriptable through System Events. Proved by
  round trip: `is_read` 1 → "Mark as Unread" → 0 → "Mark All as Read" → 1.
  `bridge/mac/imsg-read` does it; the collector calls it after the local marks
  are committed. Never write `is_read` into chat.db directly — going through
  Messages is what makes the change reach the iPhone.
  - `--all` does NOT steal focus: no window raised, no selection changed,
    frontmost app unchanged (measured). `--chat` MUST open the conversation,
    which pulls Messages forward — that is why `push_read` defaults to `all`.
  - **The menu is DORMANT while Messages is in the background** (2026-09-04).
    With a real unread and the Dock badge at 1, EVERY Conversation-menu item
    read `enabled=false` through System Events, even with the menu forced
    open — AppKit validates menus against the responder chain of the ACTIVE
    app. `imsg-read` used to read "disabled" as "nothing unread" and exit 0,
    so every push was a silent no-op unless you happened to be using
    Messages. Now it counts what Messages itself calls unread in chat.db
    (inbound, non-tapback, `item_type=0`, newer than the chat's
    `last_read_message_timestamp` — the Dock-badge definition) before and
    after; when the menu is dormant it activates Messages for 0.7 s, clicks,
    hands focus straight back, and exits 75 with a reason if the count did
    not move. The collector records every push in
    `~/.local/state/blip/push-read.log` (exit code + status line, no content).
    A disabled menu item is NOT evidence of anything; chat.db is the referee.
  - With `push_read=all` a per-thread read pushes NOTHING by design — only
    mark-all does. Conversations read in Blip stay unread on the phone until
    the next mark-all. Documented trade-off, not a bug.
  - Needs **Accessibility** for `/usr/libexec/sshd-keygen-wrapper`, on top of
    the Full Disk Access it already has. Optional AND opt-in: `blip-check`
    reports it as a ➖ rather than failing, and does not probe it at all unless
    you pass `--markread`. The probe talks to System Events, which pops a
    SECOND Automation prompt, and a grant nobody asked for could not be
    switched back off in System Settings on macOS 26.6.2 (#36). Never fire a
    consent prompt the user did not ask for.
  - The menu item is disabled when nothing is unread, and the per-conversation
    item is NAMED for what it will do ("Mark as Read" only appears while the
    chat is unread) — treat an absent item as success, not an error.

## Things that ARE possible (verified 2026-08-31)

- **Attachments out.** `send POSIX file` works on Sequoia IF the file is staged
  in `~/Pictures/` — from anywhere else Messages fails silently (`error=25`,
  "Not Delivered"). Verified delivered for PNG and PDF. See ROADMAP.md.

Local text-send failures retain their optimistic bubble and a bounded reason
in memory, including across thread reloads. `send-state.ts` builds the QML
module `SendState.mjs`; regenerate it with the command in its header. Local
send IDs distinguish same-second sends. A reload started before a local send
or failure is discarded and retried, so it cannot erase the new state. Failed
local bubbles remain provisional and never advance read marks.
The composer keeps arrow/Home/End keys for native text editing; PageUp/PageDown
select history bubbles. `ComposerInput.qml` exposes the editable accessibility
field and draws spelling ranges supplied by `spellcheck.ts`. Draft text stays
on bounded stdin, never argv or disk; the helper emits only UTF-16 ranges.
