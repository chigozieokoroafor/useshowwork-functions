import { Temporal } from "@js-temporal/polyfill";

export const workflowPlatforms = ["INSTAGRAM", "FACEBOOK", "WHATSAPP"] as const;
export const defaultResponsePolicy = {
  timezone: "Africa/Lagos",
  days: [1, 2, 3, 4, 5],
  opens: "09:00",
  closes: "17:00",
  thresholds: [10, 30, 60],
  reopenWithAi: true,
};

export function parseResponsePolicy(value: unknown): typeof defaultResponsePolicy | null {
  if (!value || typeof value !== "object") return null;
  const { timezone, days, opens, closes, thresholds, reopenWithAi } = value as typeof defaultResponsePolicy;
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (typeof timezone !== "string" || typeof opens !== "string" || typeof closes !== "string" ||
      !time.test(opens) || !time.test(closes) || opens >= closes ||
      !Array.isArray(days) || !days.length || days.some(day => !Number.isInteger(day) || day < 1 || day > 7) ||
      !Array.isArray(thresholds) || thresholds.length !== 3 ||
      thresholds.some((n, i) => !Number.isInteger(n) || n < 1 || n > 1440 || (i > 0 && n <= thresholds[i - 1])) ||
      typeof reopenWithAi !== "boolean") return null;
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); } catch { return null; }
  return { timezone, days: [...new Set(days)], opens, closes, thresholds, reopenWithAi };
}

export function businessResponseStage(since: Date, now: Date, value: unknown) {
  const policy = parseResponsePolicy(value) ?? defaultResponsePolicy;
  const end = now.getTime();
  let day = Temporal.Instant.fromEpochMilliseconds(since.getTime()).toZonedDateTimeISO(policy.timezone).toPlainDate();
  let elapsed = 0;
  let stage = 0;
  while (day.toZonedDateTime(policy.timezone).epochMilliseconds < end) {
    if (policy.days.includes(day.dayOfWeek)) {
      const opens = day.toZonedDateTime({ timeZone: policy.timezone, plainTime: policy.opens }).epochMilliseconds;
      const closes = day.toZonedDateTime({ timeZone: policy.timezone, plainTime: policy.closes }).epochMilliseconds;
      elapsed += Math.max(0, Math.min(closes, end) - Math.max(opens, since.getTime()));
      stage = policy.thresholds.filter(minutes => elapsed >= minutes * 60_000).length;
      if (stage === 3) break;
    }
    day = day.add({ days: 1 });
  }
  return stage;
}
