// send-state.ts
function deliveryKeys(rows) {
  const occurrences = new Map;
  return rows.map((row) => {
    if (row.messageId)
      return JSON.stringify([row.chat, row.messageId]);
    const key = JSON.stringify([row.chat, row.ts, row.from_me]);
    const ordinal = occurrences.get(key) ?? 0;
    occurrences.set(key, ordinal + 1);
    return JSON.stringify([row.chat, row.ts, ordinal]);
  });
}
function priorDeliveries(rows, text) {
  const wanted = text.trim();
  return deliveryKeys(rows).filter((_, index) => {
    const row = rows[index];
    return row.from_me && !row.pending && row.text === wanted;
  });
}
function markSendFailed(items, id, reason, fallback) {
  const safeReason = reason.slice(0, 240).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ");
  const current = fallback && !items.some((item) => item.localId === id) ? items.concat([fallback]) : items;
  return current.map((item) => item.localId === id ? Object.assign({}, item, { failed: true, failureReason: safeReason }) : item);
}
export {
  deliveryKeys,
  markSendFailed,
  priorDeliveries
};
