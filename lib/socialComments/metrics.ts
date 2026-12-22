type Row = {
  at: string;
  answeredAt: string | null;
  status: string;
  sentiment: string | null;
  intent: string | null;
  topic: string | null;
  text: string;
  replyBy: string | null;
  automatic: boolean;
  state: string;
};
export function counts(keys: string[]) {
  const map = new Map<string, number>();
  for (const k of keys) map.set(k, (map.get(k) ?? 0) + 1);
  return [...map].sort((a, b) => b[1] - a[1]);
}
export function responseStats(rows: Row[]) {
  const answered = rows.filter((r) => r.answeredAt || r.state === "SENT");
  const times = answered
    .flatMap((r) =>
      r.answeredAt ? [Date.parse(r.answeredAt) - Date.parse(r.at)] : [],
    )
    .filter((v) => Number.isFinite(v) && v >= 0);
  const unknown = rows.filter(
    (r) => !r.answeredAt && ["UNKNOWN", "SENDING"].includes(r.state),
  ).length;
  return {
    total: rows.length,
    answered: answered.length,
    unknown,
    open: rows.filter((r) => r.status === "Unanswered").length,
    rate:
      rows.length && !unknown ? (100 * answered.length) / rows.length : null,
    mean: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null,
    timed: times.length,
  };
}
export function trends(rows: Row[], from: string, to: string) {
  const first = Date.parse(from),
    last = Date.parse(to);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first)
    return [];
  const step = Math.ceil(((last - first) / 86400000 + 1) / 31);
  const bars = Array.from(
    { length: 1 + Math.floor((last - first) / 86400000 / step) },
    (_, i) => ({
      day: new Date(first + 86400000 * i * step).toISOString().slice(0, 10),
      value: 0,
    }),
  );
  for (const row of rows) {
    const i = Math.floor((Date.parse(row.at) - first) / 86400000 / step);
    if (bars[i]) bars[i].value++;
  }
  return bars;
}
