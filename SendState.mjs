// send-state.ts
function seenThrough(rows, partial) {
  if (partial)
    return "";
  let latest = "";
  for (const row of rows) {
    if (row.pending === true)
      continue;
    const timestamp = String(row.ts || "");
    if (timestamp > latest)
      latest = timestamp;
  }
  return latest;
}
function deliveryKeys(rows) {
  const newerTwins = new Map;
  return rows.slice().reverse().map((row) => {
    if (row.messageId)
      return JSON.stringify([row.chat, row.messageId]);
    const twin = [row.chat, row.ts, row.from_me, row.retracted === true, row.text];
    const twinKey = JSON.stringify(twin);
    const newer = newerTwins.get(twinKey) ?? 0;
    newerTwins.set(twinKey, newer + 1);
    return JSON.stringify([...twin, newer]);
  }).reverse();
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
  priorDeliveries,
  seenThrough
};
