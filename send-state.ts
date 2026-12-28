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

export function deliveryKeys(rows: Delivery[]): string[] {
  const occurrences = new Map<string, number>();
  return rows.map(row => {
    if (row.messageId) return JSON.stringify([row.chat, row.messageId]);
    const key = JSON.stringify([row.chat, row.ts, row.from_me]);
    const ordinal = occurrences.get(key) ?? 0;
    occurrences.set(key, ordinal + 1);
    return JSON.stringify([row.chat, row.ts, ordinal]);
  });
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
