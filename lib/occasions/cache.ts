import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import {
  fetchCalendar,
  validDate,
  cleanName,
  tentative,
  reconcile,
} from "./providers";
import type { Occasion } from "./preferences";

export const DAY = 86400000;
export const available = () =>
  process.env.SHOWWORK_OCCASIONS_ENABLED === "true";
export function domainsFor(market: string) {
  // Deployment-approved jurisdictions only. No user-provided query or domain.
  const raw = JSON.parse(process.env.OCCASION_RESEARCH_DOMAINS || "{}")[market];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (d): d is string =>
        typeof d === "string" && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d),
    )
    .slice(0, 8);
}
export function verifyResearch(
  rows: unknown,
  market: string,
  year: number,
  domains: string[],
  now: Date,
) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r): r is Occasion => {
      if (
        !r ||
        ![market, market.slice(0, 2)].includes(r.market) ||
        !["public", "cultural"].includes(r.kind) ||
        !["confirmed", "tentative", "unverified"].includes(r.status) ||
        !cleanName(r.occasion) ||
        (r.status === "confirmed" && tentative.test(r.occasion)) ||
        !validDate(r.date, year)
      )
        return false;
      if (
        typeof r.evidenceDate !== "string" ||
        !validDate(r.evidenceDate, Number(r.evidenceDate.slice(0, 4))) ||
        r.evidenceDate > now.toISOString().slice(0, 10)
      )
        return false;
      try {
        const url = new URL(r.source);
        return (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          domains.some(
            (d) => url.hostname === d || url.hostname.endsWith("." + d),
          )
        );
      } catch {
        return false;
      }
    })
    .slice(0, 80);
}
export async function queueYears(market: string, years: number[]) {
  const current = new Date().getUTCFullYear();
  const accepted = [...new Set(years)].filter(
    (y) => Number.isInteger(y) && y >= current - 1 && y <= current + 2,
  );
  if (accepted.length)
    await db.occasionCache.createMany({
      data: accepted.map((year) => ({ market, year })),
      skipDuplicates: true,
    });
}
export async function prepareYears() {
  const year = new Date().getUTCFullYear();
  await db.$executeRaw`INSERT INTO "OccasionCache" ("market","year")
 SELECT DISTINCT "market", y FROM "OccasionPreference" CROSS JOIN generate_series(${year}::int,${year + 1}::int) y
 ON CONFLICT DO NOTHING`;
}
export async function refreshNext(
  load = fetchCalendar,
  lookup = async (m: string, y: number, d: string[]) =>
    (await import("../openai")).researchPublicCalendar(m, y, d),
) {
  const now = new Date();
  const row = await db.occasionCache.findFirst({
    where: { nextCheck: { lte: now } },
    orderBy: { nextCheck: "asc" },
  });
  if (!row) return false;
  const { market, year } = row;
  const lease = randomUUID();
  const claim = await db.occasionCache.updateMany({
    where: { market, year, nextCheck: { lte: now } },
    data: { lease, nextCheck: new Date(+now + 5 * 60000) },
  });
  if (!claim.count) return false;
  const where = { market, year, lease };
  try {
    const active = await db.occasionPreference.findFirst({
      where: { market },
      select: { calendarId: true },
    });
    if (!active || year < now.getUTCFullYear() - 1) {
      await db.occasionCache.deleteMany({ where });
      return true;
    }
    let failed = false;
    const fresh = await load(market, year).catch(() => {
      failed = true;
      return [] as Occasion[];
    });
    const domains = domainsFor(market);
    const due = !row.researchedAt || +now - +row.researchedAt >= 7 * DAY;
    const previous = (row.events as Occasion[]).filter(
      (e) =>
        e.evidenceDate &&
        domains.some((d) => {
          const h = new URL(e.source).hostname;
          return h === d || h.endsWith("." + d);
        }),
    );
    let extra =
      row.researchedAt && +now - +row.researchedAt < 7 * DAY ? previous : [];
    const gap =
      (!!row.refreshedAt && +now - +row.refreshedAt > 2 * DAY) ||
      !fresh.length ||
      fresh.some((e) => e.status !== "confirmed") ||
      previous.length > 0;
    if (gap && domains.length && due) {
      // Reserve before outbound requests, including when provider calls time out.
      const reserved = await db.occasionCache.updateMany({
        where,
        data: {
          researchedAt: now,
          // A failed lookup must not give old research a fresh timestamp.
          events: JSON.parse(
            JSON.stringify(
              (row.events as Occasion[]).filter((e) => !e.evidenceDate),
            ),
          ),
        },
      });
      if (!reserved.count) return false;
      extra = await lookup(market, year, domains)
        .then((rows) => verifyResearch(rows, market, year, domains, now))
        .catch(() => []);
    }
    if (failed && !extra.length) throw Error("sources unavailable");
    // Replace the entire year in a single write so removed dates disappear.
    const canonicalName = (e: Occasion) =>
      e.occasion
        .toLowerCase()
        .replace(/[’']/g, "")
        .replace(
          /\s*(?:[-–]|\()\s*(?:day \d|replacement holiday|observed).*$/,
          "",
        )
        .trim();
    const authoritative = new Set(extra.map(canonicalName));
    const events = reconcile([
      ...fresh.filter((e) => !authoritative.has(canonicalName(e))),
      ...extra,
    ]);
    const pending = events.some((e) => e.status !== "confirmed");
    const status = !events.length ? "missing" : pending ? "partial" : "ready";
    await db.occasionCache.updateMany({
      where,
      data: {
        events: JSON.parse(JSON.stringify(events)),
        lease: null,
        failures: 0,
        refreshedAt: now,
        status,
        nextCheck: new Date(+now + (pending ? DAY / 2 : DAY)),
      },
    });
  } catch {
    await db.occasionCache.updateMany({
      where,
      data: {
        status: "retry",
        failures: { increment: 1 },
        lease: null,
        nextCheck: new Date(
          +now + Math.min(DAY, 900000 * 2 ** Math.min(row.failures, 7)),
        ),
      },
    });
  }
  return true;
}
