import { db } from "@/lib/db";
import { sourceAllowed } from "../knowledge/researchPlan";
import { DAY, queueYears } from "./cache";
import {
  contextPrefix,
  excluded,
  preferences,
  type Occasion,
  type OccasionContext,
} from "./preferences";

export async function occasionContext(
  calendarId: string,
  dates: unknown[],
  excludedDomains: string[],
) {
  const config = await db.occasionPreference.findUnique({
    where: { calendarId },
  });
  if (!config) return "";
  const prefs = preferences(config.preferences);
  const iso = dates
    .map((d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d)))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  const years = iso.length
    ? [...new Set(iso.map((d) => Number(d.slice(0, 4))))]
    : [new Date().getUTCFullYear()];
  const rows = await db.occasionCache.findMany({
    where: { market: prefs.market, year: { in: years } },
  });
  const missing = years.filter((y) => !rows.some((r) => r.year === y));
  if (
    missing.length &&
    !(
      process.env.NODE_ENV === "development" &&
      process.env.SHOWWORK_SHARED_DATA_URL
    )
  )
    await queueYears(prefs.market, missing);
  const events = rows
    .flatMap((row) => {
      if (!row.refreshedAt || Date.now() - row.refreshedAt.getTime() > 2 * DAY)
        return [];
      return (row.events as Occasion[]).filter(
        (e) =>
          e.status === "confirmed" &&
          (!e.evidenceDate ||
            (!!row.researchedAt &&
              Date.now() - row.researchedAt.getTime() < 7 * DAY)) &&
          (!iso.length ||
            (e.date >= iso[0] && e.date <= iso[iso.length - 1])) &&
          (e.kind !== "public" || prefs.publicHolidays) &&
          sourceAllowed(e.source, excludedDomains) &&
          !excluded(e.occasion, prefs.exclude),
      );
    })
    .slice(0, 100);
  const context: OccasionContext = { ...prefs, excludedDomains, events };
  return contextPrefix + JSON.stringify(context) + "\n";
}
