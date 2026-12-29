#!/usr/bin/env bun
/**
 * Blip thread loader — fetches one conversation and decorates it for the
 * bubble view.
 *
 * The decoration (day separators, sender grouping, which bubble shows a
 * timestamp) is pure and lives here rather than in QML so it can be tested.
 * QML just renders what it is handed.
 *
 *   bun thread.ts <chat-id> [limit]
 */

import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  chatKey,
  dedupeSelfEcho,
  isGroupChat,
  loadState,
  type AttachmentMeta,
  type ImsgMessage,
  type LinkCard,
  type Tapback,
} from "./collector";
import { bridgeFor } from "./source";
import { deliveryKeys } from "./send-state";
import { effectiveAliasMap } from "./person-fold.ts";
export { dedupeSelfEcho };

const HOME = process.env.HOME ?? homedir();

/** Only http(s) cards are shown; anything else is not clickable-safe. */
export function normalizeLink(l: ImsgMessage["link"]): LinkCard | null {
  if (!l || typeof l !== "object") return null;
  const url = String(l.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  // Invariant: "https://apple.com@evil.example/" — userinfo lets the card footer lie about the host.
  if (/^https?:\/\/[^/?#]*@/i.test(url)) return null;
  const image_id = String(l.image_id ?? "");
  return {
    url,
    title: String(l.title ?? "").trim(),
    summary: String(l.summary ?? "").trim(),
    image_id: /^[0-9]{1,18}$/.test(image_id) ? image_id : "",
  };
}

/** "omarchy.org" for a card's footer. */
export function linkHost(url: string): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url);
  return (m ? m[1] : url).replace(/^www\./, "").toLowerCase();
}

/** Messages closer together than this belong to the same visual cluster. */
export const GROUP_GAP_MINUTES = 15;

export interface Bubble {
  messageId?: string;
  ts: string;
  from_me: boolean;
  name: string;
  text: string;
  /** The chat this bubble actually arrived through — a folded person's
   *  conversation spans messengers, and a reply must aim at the channel the
   *  conversation is on, not at the row's canonical id. "" on pending
   *  bubbles, which have not chosen a channel yet. */
  chat: string;
  /** The bubble's own service ("iMessage" / "SMS" / "WhatsApp"). */
  service: string;
  /** Non-empty on the first message of a new calendar day: "Today", "Aug 28". */
  day: string;
  /** First bubble of a run by one sender — gets the rounded outer corner. */
  groupStart: boolean;
  /** Last bubble of a run — carries the timestamp, like iMessage. */
  groupEnd: boolean;
  /** "9:41 PM" (or whatever `timeFormat` says), shown only on groupEnd. */
  time: string;
  /** "Read 4:42 PM" — only on the NEWEST read from-me bubble, like iMessage. */
  receipt: string;
  /** Reactions folded onto this bubble; [] when none. */
  tapbacks: Tapback[];
  /** Attachment chips ("📷 IMG_4502.png"); metadata only, files stay on the Mac. */
  attachments: AttachmentMeta[];
  /** Inline-reply context: the quoted snippet, "" when not a reply. */
  replyText: string;
  replyMine: boolean;
  edited: boolean;
  /** Rich-link preview card, null when the message has none. */
  link: LinkCard | null;
  /** An unsent message renders as a tombstone, not a bubble. */
  retracted: boolean;
  /** Screen/bubble effect short name ("confetti"), "" when none. */
  effect: string;
  audio: boolean;
  /** Escaped rich text with clickable anchors; "" when the text has no URL
   *  (QML keeps the cheap PlainText path then). */
  html: string;
  /** A message of yours that Messages could not deliver (chat.db error≠0) —
   *  rendered as a red "Not Delivered" tag. */
  failed: boolean;
  /** Drawn the moment Enter was pressed, before the Mac has written the row;
   *  "Sending…" replaces the time. Absent on every real bubble. */
  pending?: boolean;
  localId?: string;
  failureReason?: string;
}

/** A send in flight: what was typed, where, and when Enter was pressed
 *  (local "YYYY-MM-DD HH:MM:SS"). Lives in BarWidget memory only. */
export interface PendingSend {
  chat: string;
  text: string;
  ts: string;
  localId?: string;
  failed?: boolean;
  failureReason?: string;
  matchedRows?: string[];
}

export interface ThreadOutput {
  ok: boolean;
  partial?: boolean;
  online: boolean;
  error: string;
  bubbles: Bubble[];
  /** Sends for this chat the Mac has not written yet (`--pending-stdin`). */
  pending?: PendingSend[];
}


/**
 * How times and dates read. Qt format strings, set on the widget's shell.json
 * entry exactly the way Omarchy's clock takes its `format` — the same string
 * drives Qt in QML and formatStamp() here, so the list and the bubbles agree.
 * Defaults are what Messages shows on a US Mac; BarWidget swaps the time for
 * "HH:mm" when the locale has no AM/PM.
 */
export interface Formats {
  time: string;
  date: string;
  dateWithYear: string;
}

export const DEFAULT_FORMATS: Formats = { time: "h:mm AP", date: "MMM d", dateWithYear: "MMM d, yyyy" };

/** `--time-format`, `--date-format`, `--date-format-with-year` from argv; unset keeps the default. */
export function formatsFromArgv(argv: readonly string[], defaults = DEFAULT_FORMATS): Formats {
  const flag = (name: string, fallback: string) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1]! : fallback;
  };
  return {
    time: flag("--time-format", defaults.time),
    date: flag("--date-format", defaults.date),
    dateWithYear: flag("--date-format-with-year", defaults.dateWithYear),
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June",
                "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Qt's QDateTime::toString() for a "YYYY-MM-DD HH:MM:SS" stamp, the tokens
 * Blip needs: d dd ddd dddd · M MM MMM MMMM · yy yyyy · h hh H HH · m mm · s ss ·
 * AP ap A a, and 'quoted literals' with '' as an apostrophe. h/hh are 12-hour
 * when an AM/PM token is present, 24-hour otherwise, as in Qt. Works on the
 * string so a Mac-local stamp never meets the Linux time zone. Malformed
 * input formats to "".
 */
export function formatStamp(ts: string, pattern: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(ts);
  if (!m) return "";
  const [year, month, day, hour = "00", minute = "00", second = "00"] =
    m.slice(1) as [string, string, string, string?, string?, string?];
  const h24 = Number(hour);
  const h12 = h24 % 12 || 12;                                   // 0 and 12 read as 12
  const ampm = h24 < 12 ? "am" : "pm";
  const twelveHour = /[Aa]/.test(pattern.replace(/'(?:[^']|'')*'/g, ""));
  const weekday = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay();

  const field = (v: string, n: number) => (n === 1 ? String(Number(v)) : v);          // "08" → "8" | "08"
  const clock = (h: number, n: number) => (n === 1 ? String(h) : String(h).padStart(2, "0"));
  const name = (names: string[], i: number, n: number) => (n === 3 ? names[i]!.slice(0, 3) : names[i]!);

  // Algorithm: One pass: '' · 'literal' · an unterminated quote runs to the end · AP/ap · a run of one letter.
  return pattern.replace(/''|'((?:[^']|'')*)'|'(.*)$|AP|ap|([A-Za-z])\3*/g, (tok, quoted, tail, letter) => {
    if (tok === "''") return "'";
    if (quoted !== undefined) return quoted.replace(/''/g, "'");
    if (tail !== undefined) return tail;
    if (tok === "AP" || tok === "A") return ampm.toUpperCase();
    if (tok === "ap" || tok === "a") return ampm;
    const n = tok.length;
    switch (letter) {
      case "y": return n >= 4 ? year : n === 2 ? year.slice(2) : tok;
      case "M": return n >= 3 ? name(MONTHS, Number(month) - 1, n) : field(month, n);
      case "d": return n >= 3 ? name(DAYS, weekday, n) : field(day, n);
      case "H": return clock(h24, n);
      case "h": return clock(twelveHour ? h12 : h24, n);
      case "m": return field(minute, n);
      case "s": return field(second, n);
      default: return tok;                                       // unknown letters pass through, as in Qt
    }
  });
}

/** "2026-08-30 21:08:22" → "9:08 PM" by default; "21:08" with timeFormat "HH:mm". */
export function clockLabel(ts: string, time = DEFAULT_FORMATS.time): string {
  return formatStamp(ts, time);
}

/** "Today" / "Yesterday", else the date — with the year when it is not this year. */
export function dayLabel(ts: string, today: string, formats = DEFAULT_FORMATS): string {
  const date = ts.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  if (date === today) return "Today";

  const d = new Date(`${date}T00:00:00`);
  const t = new Date(`${today}T00:00:00`);
  const diffDays = Math.round((t.getTime() - d.getTime()) / 86400000);
  if (diffDays === 1) return "Yesterday";

  return formatStamp(ts, date.slice(0, 4) === today.slice(0, 4) ? formats.date : formats.dateWithYear);
}

/** Minutes between two "YYYY-MM-DD HH:MM:SS" stamps. */
export function minutesBetween(a: string, b: string): number {
  const pa = Date.parse(a.replace(" ", "T"));
  const pb = Date.parse(b.replace(" ", "T"));
  if (Number.isNaN(pa) || Number.isNaN(pb)) return Number.POSITIVE_INFINITY;
  return Math.abs(pb - pa) / 60000;
}


/**
 * Turn a chronological message list into bubbles.
 *
 * A new group starts when the sender changes, the day changes, or more than
 * GROUP_GAP_MINUTES have passed. Only the last bubble of a group shows its
 * timestamp — that is what keeps a long back-and-forth readable instead of
 * stamping every single line.
 */
export function decorate(msgs: ImsgMessage[], today: string, formats = DEFAULT_FORMATS): Bubble[] {
  const out: Bubble[] = [];

  // Invariant: iMessage shows "Read" under only the newest read message you sent.
  let receiptIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i]!.from_me && msgs[i]!.read_at) { receiptIdx = i; break; }
  }

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i]!;
    const prev = i > 0 ? msgs[i - 1]! : null;
    const next = i < msgs.length - 1 ? msgs[i + 1]! : null;

    const newDay = !prev || prev.ts.slice(0, 10) !== m.ts.slice(0, 10);
    // Invariant: In a group, two members' messages must not merge into one run under
    // the first name — so a run breaks on sender (handle) change, not only
    // on the from_me flip.
    const sameSender = (a: ImsgMessage, b: ImsgMessage) =>
      a.from_me === b.from_me && (a.from_me || a.handle === b.handle);
    const groupStart =
      !prev ||
      newDay ||
      !sameSender(prev, m) ||
      minutesBetween(prev.ts, m.ts) > GROUP_GAP_MINUTES;
    const groupEnd =
      !next ||
      next.ts.slice(0, 10) !== m.ts.slice(0, 10) ||
      !sameSender(m, next) ||
      minutesBetween(m.ts, next.ts) > GROUP_GAP_MINUTES;

    out.push({
      messageId: m.guid || (m.id == null ? undefined : String(m.id)),
      ts: m.ts,
      from_me: m.from_me,
      name: m.name ?? m.handle ?? "",
      chat: chatKey(m),
      service: String(m.service ?? ""),
      // Invariant: U+FFFC is the object-replacement placeholder Messages leaves where an
      // attachment sat; the chip row carries that information instead.
      text: (m.text ?? "").replace(/￼/g, "").trim(),
      day: newDay ? dayLabel(m.ts, today, formats) : "",
      groupStart,
      groupEnd,
      time: groupEnd ? clockLabel(m.ts, formats.time) : "",
      receipt: i === receiptIdx ? receiptLabel(m.read_at!, today, formats) : "",
      tapbacks: m.tapbacks ?? [],
      // Invariant: Belt to imsg 1.5.1's suspenders: link-preview payloads are not files.
      attachments: (m.attachments ?? []).filter(
        (a) => !String(a.name || "").endsWith(".pluginPayloadAttachment"),
      ),
      replyText: m.reply_to?.text ?? "",
      replyMine: m.reply_to?.from_me ?? false,
      edited: m.edited === true,
      link: normalizeLink(m.link),
      retracted: m.retracted === true,
      effect: m.effect ?? "",
      audio: m.audio === true,
      html: linkify((m.text ?? "").replace(/￼/g, "").trim()),
      failed: m.from_me && typeof m.error === "number" && m.error !== 0,
    });
  }

  return out;
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]!);
}

const URL_RE = /\bhttps?:\/\/[^\s<>"']+|\bwww\.[^\s<>"']+\.[^\s<>"']+/g;

/**
 * Message text → rich text with clickable anchors. The text is UNTRUSTED
 * (anyone can send "<img src=x>"), so non-URL segments are HTML-escaped and
 * URLs are matched on the RAW string, then escaped separately for href and
 * display — nothing a sender types is ever interpreted as markup.
 * Returns "" when the text holds no URL, so plain messages keep the cheap
 * PlainText render path.
 */
export function linkify(text: string): string {
  const t = String(text ?? "");
  URL_RE.lastIndex = 0;
  if (!URL_RE.test(t)) return "";
  URL_RE.lastIndex = 0;
  let out = "";
  let pos = 0;
  for (let m = URL_RE.exec(t); m !== null; m = URL_RE.exec(t)) {
    out += escapeHtml(t.slice(pos, m.index));
    // Invariant: Trailing punctuation reads as prose, not URL: "see https://x.com."
    let url = m[0].replace(/[.,;:!?\]]+$/, "");
    // Invariant: A ")" that closes a "(" inside the URL belongs to it (Wikipedia_(band)).
    while (url.endsWith(")") && (url.split("(").length) < (url.split(")").length)) url = url.slice(0, -1);
    url = url.replace(/[.,;:!?\]]+$/, "");
    const href = url.startsWith("www.") ? "https://" + url : url;
    out += `<a href="${escapeHtml(href)}">${escapeHtml(url)}</a>`;
    pos = m.index + url.length;
  }
  out += escapeHtml(t.slice(pos));
  return out.replace(/\n/g, "<br>");
}

// Invariant: ------------------------------------------------------------ pending sends
//
// A send used to be: osascript on the Mac, a 1.5 s "beat" for Messages to
// write the row, a thread reload — three seconds of "sending…" under an
// unchanged compose field. Now the view draws the bubble as Enter is pressed
// and hands every reload the list of sends still in flight; this is where a
// provisional bubble is kept until its real row appears, or resolved by it.

/** A send older than this without a row is given up on (never marked failed:
 *  imsg-send exited 0, so it most likely went; the next real reload shows it). */
export const PENDING_MAX_AGE_MS = 2 * 60 * 1000;
/** A real row may carry a Mac timestamp a little BEHIND the Linux clock. */
const PENDING_SKEW_MS = 5 * 60 * 1000;

function stampMs(ts: string): number {
  return Date.parse(String(ts).replace(" ", "T"));
}

/** The bubble for a send in flight, decorated against the bubble before it
 *  the way decorate() would: same run when it follows one of yours within
 *  the gap (that bubble then loses its time), a day divider when it starts one. */
export function pendingBubble(prev: Bubble | undefined, send: PendingSend, today: string, formats = DEFAULT_FORMATS): { bubble: Bubble; prev: Bubble | undefined } {
  const ts = send.ts;
  const newDay = !prev || prev.ts.slice(0, 10) !== ts.slice(0, 10);
  const groupStart = !prev || newDay || !prev.from_me || minutesBetween(prev.ts, ts) > GROUP_GAP_MINUTES;
  const bubble: Bubble = {
    ts,
    from_me: true,
    name: "",
    text: send.text.trim(),
    chat: "",
    service: "",
    day: newDay ? dayLabel(ts, today, formats) : "",
    groupStart,
    groupEnd: true,
    time: clockLabel(ts, formats.time),
    receipt: "",
    tapbacks: [],
    attachments: [],
    replyText: "",
    replyMine: false,
    edited: false,
    link: null,
    retracted: false,
    effect: "",
    audio: false,
    html: linkify(send.text.trim()),
    failed: send.failed === true,
    pending: true,
    ...(send.localId ? { localId: send.localId } : {}),
    ...(send.failureReason ? { failureReason: send.failureReason } : {}),
  };
  return { bubble, prev: prev && !groupStart ? { ...prev, groupEnd: false, time: "" } : prev };
}

function matchingDelivery(
  send: PendingSend,
  bubbles: Bubble[],
  keys: string[],
  taken: Set<string>,
): string | undefined {
  if (send.failed === true) return;
  const text = send.text.trim();
  const earliest = stampMs(send.ts) - PENDING_SKEW_MS;
  for (let index = bubbles.length - 1; index >= 0; index--) {
    const bubble = bubbles[index]!;
    if (!bubble.from_me || bubble.retracted || bubble.pending || taken.has(keys[index]!)) continue;
    if (bubble.text !== text || stampMs(bubble.ts) < earliest) continue;
    return keys[index];
  }
}

function outstandingSends(bubbles: Bubble[], live: PendingSend[]): PendingSend[] {
  // Invariant: A delivery can only resolve one send across successive reloads.
  const taken = new Set(live.flatMap(send => send.matchedRows ?? []));
  const keys = deliveryKeys(bubbles);
  const open: PendingSend[] = [];
  for (const send of live) {
    const delivery = matchingDelivery(send, bubbles, keys, taken);
    if (delivery === undefined) open.push(send);
    else taken.add(delivery);
  }
  const matchedRows = [...taken];
  return open.map(send => send.failed || !matchedRows.length ? send : { ...send, matchedRows });
}

export function withPendingSends(bubbles: Bubble[], pending: PendingSend[], today: string, formats = DEFAULT_FORMATS, now = Date.now()): { bubbles: Bubble[]; pending: PendingSend[] } {
  const live = pending.filter(send => {
    const sentAtMs = stampMs(send.ts);
    return Number.isFinite(sentAtMs) && (send.failed === true || now - sentAtMs <= PENDING_MAX_AGE_MS);
  }).sort((first, second) => first.ts < second.ts ? -1 : first.ts > second.ts ? 1 : 0);
  if (!live.length) return { bubbles, pending: [] };
  const open = outstandingSends(bubbles, live);
  const merged = bubbles.slice();
  for (const send of open) {
    const { bubble, prev } = pendingBubble(merged[merged.length - 1], send, today, formats);
    if (prev) merged[merged.length - 1] = prev;
    merged.push(bubble);
  }
  return { bubbles: merged, pending: open };
}

/** `--pending-stdin`: the view's in-flight sends, JSON on stdin (message
 *  text never rides argv). Anything malformed reads as "none". */
export function parsePendingSends(raw: string): PendingSend[] {
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((p) => p && typeof p.chat === "string" && typeof p.text === "string" && typeof p.ts === "string");
  } catch { return []; }
}

function receiptDay(readAt: string, today: string, formats: typeof DEFAULT_FORMATS): string {
  const day = dayLabel(readAt, today, formats);
  if (day !== "Yesterday") return day;
  const hour = formatStamp(readAt, "HH");
  if (hour === "23") return "last night";
  return hour === "00" ? "yesterday morning" : day;
}

/** "Read 4:42 PM" today, "Read Yesterday 9:03 AM" or "Read last night 11:40 PM" for the day before. */
export function receiptLabel(readAt: string, today: string, formats = DEFAULT_FORMATS): string {
  const clock = clockLabel(readAt, formats.time);
  if (!clock) return "Read";
  const day = receiptDay(readAt, today, formats);
  return day === "Today" ? `Read ${clock}` : `Read ${day} ${clock}`;
}

/** Local calendar date — toISOString() is UTC and flips "Today" at 8pm EDT. */
export function localToday(now = new Date()): string {
  const y = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${mo}-${d}`;
}

/** How far back to scan `recent` for a group's messages. */
export const GROUP_SCAN_WINDOW = 1500;

/**
 * Normalise a fetched window into this thread's chronological messages.
 * `recent` is newest-first and mixed across chats; `thread` is already
 * oldest-first and single-chat. Both end up oldest-first, last `limit` only.
 */
/** Chat ids that belong to one Messages conversation (re-keyed group or
 *  merged DM). `chat` itself is always included so a missing alias map
 *  still loads that row. */
export function chatsForThread(chat: string, aliases: Record<string, string> = {}): string[] {
  const canon = aliases[chat] ?? chat;
  const ids = new Set<string>([chat, canon]);
  for (const [alias, target] of Object.entries(aliases)) {
    if (target === canon) ids.add(alias);
  }
  return [...ids];
}

export function selectThread(
  raw: ImsgMessage[],
  chat: string,
  group: boolean,
  limit: number,
  selfChats: string[] = [],
  aliases: Record<string, string> = {},
): ImsgMessage[] {
  // Invariant: Exact-filter DMs too: `imsg thread` matches the handle by SUBSTRING, so
  // +15551234567 can pull rows from +995551234567 into the wrong conversation
  // (Codex finding #3).
  // A DM is scoped by CHAT, not by sender: the same handle's messages in a
  // group carry the group's chat id and must stay out of the 1:1 thread.
  // A group request: the bridge already scoped `thread --chat` to the whole
  // re-key cluster and every row keeps its ORIGINAL chat id, so filtering on
  // the requested id threw the alias rows' history away (9 rows from the Mac,
  // 6 bubbles here — Astra #8). Trust the cluster; keep every group row.
  // A merged DM (phone + email) is the same shape: keep every alias id.
  const ids = new Set(chatsForThread(chat, aliases));
  let msgs = group
    ? raw.filter((m) => isGroupChat(chatKey(m)))
    : raw.filter((m) => ids.has(chatKey(m)) || (m.handle === chat && !isGroupChat(chatKey(m))));
  msgs = [...msgs].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  msgs = dedupeSelfEcho(msgs, selfChats);
  return msgs.length > limit ? msgs.slice(msgs.length - limit) : msgs;
}


export function loadThread(
  chat: string,
  limit: number,
  today: string,
  formats = DEFAULT_FORMATS,
  runner = spawnSync,
  state = loadState(),
): ThreadOutput {
  // Invariant: Groups load by EXACT chat id (imsg ≥1.8.0 `thread --chat`). The old
  // recent-window scan cost ~20× the rows and missed anything older than
  // the window — which made historical search hits open empty threads.
  // Both shapes load by EXACT chat id: `thread <handle>` matched the handle
  // by SUBSTRING and included that person's group posts, which then ate the
  // window (war room #14). A DM's chat_identifier IS the handle.
  // A person-folded DM spans messengers: one fetch per member chat, merged
  // into one timeline. A bridge that proved unreachable answers for its
  // whole family (one sleeping Mac, not N timeouts).
  const group = isGroupChat(chat);
  const effective = effectiveAliasMap(state.chatAliases, state.personAliases);
  const members = group ? [chat] : chatsForThread(chat, effective);
  const rows: ImsgMessage[] = [];
  let anyAnswered = false;
  let sawUnreachable = false;
  let error = "";
  const deadBridges = new Set<string>();
  for (const member of members) {
    const bridge = bridgeFor(member);
    const key = [bridge.cmd, ...bridge.args].join(" ");
    if (deadBridges.has(key)) continue;
    const res = runner(bridge.cmd, [...bridge.args, "--json", "--rich", "thread", "--chat", member, String(limit)], {
      encoding: "utf8",
      timeout: 15000, maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status === 69 || res.status === 255) {
      deadBridges.add(key);
      sawUnreachable = true;
      continue;
    }
    if (res.status !== 0) {
      error = error || (res.stderr || "").toString().trim().split("\n")[0] || `imsg exit ${res.status}`;
      continue;
    }
    try {
      const parsed = JSON.parse(res.stdout as string);
      if (!Array.isArray(parsed)) throw new Error("not an array");
      rows.push(...(parsed as ImsgMessage[]));
      anyAnswered = true;
    } catch (e) {
      error = error || `bad JSON from imsg: ${e}`;
    }
  }
  if (!anyAnswered) {
    return {
      ok: false,
      online: !sawUnreachable,
      error: sawUnreachable ? "Mac unreachable" : error || "no bridge answered",
      bubbles: [],
    };
  }
  const msgs = selectThread(rows, chat, group, limit, state.selfChats, effective);
  return { ok: true, online: true, partial: sawUnreachable || error !== "", error: "", bubbles: decorate(msgs, today, formats) };
}

/**
 * CLI convenience: `qs ipc call … goto 15550100001` cannot carry a leading
 * "+", so a bare FULL number (10+ digits) is E.164-ified here. Short codes
 * are 3–8 digits and are their own chat_identifier in chat.db ("99123");
 * "+"-prefixing those made every short-code SMS thread load EMPTY (2.2.1).
 * BlipView passes the exact chat id, which must always go through verbatim.
 */
export function cliChatArg(raw: string): string {
  const s = String(raw ?? "").trim();
  return /^[0-9]{10,}$/.test(s) ? "+" + s : s;
}

if (import.meta.main) {
  const chat = cliChatArg(process.argv[2] ?? "");
  const limit = Number(process.argv[3] ?? 80) || 80;
  const today = localToday();
  try {
    const formats = formatsFromArgv(process.argv);
    const result = loadThread(chat, limit, today, formats);
    if (process.argv.includes("--pending-stdin")) {
      const mine = parsePendingSends(readFileSync(0, "utf8")).filter((p) => p.chat === chat);
      if (result.ok) {
        const merged = withPendingSends(result.bubbles, mine, today, formats);
        result.bubbles = merged.bubbles;
        result.pending = merged.pending;
      } else {
        result.pending = mine;
      }
    }
    console.log(JSON.stringify(result));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, online: false, error: String(e), bubbles: [] }));
  }
}
