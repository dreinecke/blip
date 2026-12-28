// Invariant: Pure local-send state shared by the QML renderer and tests.
// Rebuild the QML module: bun build send-state.ts --target browser --format esm --outfile SendState.mjs
export interface LocalSend {
  localId?: string;
  failed?: boolean;
  failureReason?: string;
}

interface Delivery {
  chat: string;
  ts: string;
  messageId?: string;
  text: string;
  from_me: boolean;
  pending?: boolean;
  retracted?: boolean;
}

export function seenThrough(rows: Pick<Delivery, "pending" | "ts">[], partial: boolean): string {
  if (partial) return "";
  let latest = "";
  for (const row of rows) {
    if (row.pending === true) continue;
    const timestamp = String(row.ts || "");
    if (timestamp > latest) latest = timestamp;
  }
  return latest;
}

// Invariant: Rows without an identity are numbered among their twins, newest first.
// A row that leaves the window then cannot make a matched delivery look new.
export function deliveryKeys(rows: Delivery[]): string[] {
  const newerTwins = new Map<string, number>();
  return rows.slice().reverse().map(row => {
    if (row.messageId) return JSON.stringify([row.chat, row.messageId]);
    const twin = [row.chat, row.ts, row.from_me, row.retracted === true, row.text];
    const twinKey = JSON.stringify(twin);
    const newer = newerTwins.get(twinKey) ?? 0;
    newerTwins.set(twinKey, newer + 1);
    return JSON.stringify([...twin, newer]);
  }).reverse();
}

export function priorDeliveries(rows: Delivery[], text: string): string[] {
  const wanted = text.trim();
  return deliveryKeys(rows).filter((_, index) => {
    const row = rows[index]!;
    return row.from_me && !row.pending && row.text === wanted;
  });
}

/** Change exactly one optimistic send, even when several share a timestamp. */
export function markSendFailed<T extends LocalSend>(items: T[], id: string, reason: string, fallback?: T): T[] {
  const safeReason = reason.slice(0, 240).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
  const current = fallback && !items.some((item) => item.localId === id) ? items.concat([fallback]) : items;
  return current.map((item) => item.localId === id
    ? Object.assign({}, item, { failed: true, failureReason: safeReason }) : item);
}
