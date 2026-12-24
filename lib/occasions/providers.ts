import type { Occasion } from "./preferences";

export const government = "https://www.gov.uk/bank-holidays.json";
const divisions: Record<string, string> = {
  "GB-ENG": "england-and-wales",
  "GB-WLS": "england-and-wales",
  "GB-SCT": "scotland",
  "GB-NIR": "northern-ireland",
};
export function validDate(value: unknown, year: number): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !value.startsWith(year + "-")
  )
    return false;
  const time = Date.parse(value);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}
export const cleanName = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim().length > 0 &&
  v.length <= 130 &&
  !/[<>\x00-\x1f]/.test(v);
export const tentative =
  /tentative|provisional|estimated|unconfirmed|subject to|to be confirmed|tbc|predicted/i;
const lunar =
  /eid|ramadan|fitr|adha|hijri|mawlid|ashura|muharram|hari raya|tabaski|salah|moon sighting/i;
export type ReadFeed = (url: string) => Promise<unknown>;
async function readFeed(url: string) {
  const r = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(9000),
  });
  if (r.status === 204 || r.status === 404) return null;
  if (!r.ok) throw Error("Holiday feed unavailable");
  return r.json();
}
type Row = {
  date: string;
  name: string;
  countryCode: string;
  global: boolean;
  counties?: string[];
  types: string[];
};
type Regional = {
  name: string;
  date: { iso: string };
  type: string[];
  primary_type?: string;
  states?: string | { abbrev?: string; iso?: string }[];
  description?: string;
};
export async function fetchCalendar(
  market: string,
  year: number,
  read: ReadFeed = readFeed,
  key = process.env.CALENDARIFIC_API_KEY,
) {
  const country = market.slice(0, 2),
    division = divisions[market];
  const events: Occasion[] = [];
  const add = (
    date: unknown,
    name: unknown,
    source: string,
    kind: Occasion["kind"],
    note = "",
    official = false,
  ) => {
    if (!validDate(date, year) || !cleanName(name)) return;
    const status =
      tentative.test(name + " " + note) || (!official && lunar.test(name))
        ? "tentative"
        : kind === "public" || official
          ? "confirmed"
          : "unverified";
    events.push({ date, occasion: name, source, kind, status });
  };
  if (division) {
    const data = (await read(government)) as Record<
      string,
      { events: { date: string; title: string; notes: string }[] }
    >;
    for (const item of data?.[division]?.events || [])
      add(
        item.date,
        item.title + (item.notes ? " (" + item.notes + ")" : ""),
        government,
        "public",
        item.notes,
        true,
      );
    if (events.length) return events;
  }
  const endpoint =
    "https://date.nager.at/api/v3/PublicHolidays/" + year + "/" + country;
  const failures: string[] = [];
  try {
    const rows = (await read(endpoint)) as Row[] | null;
    for (const h of rows ?? []) {
      if (
        h.countryCode !== country ||
        (h.global !== true &&
          !(Array.isArray(h.counties) && h.counties.includes(market))) ||
        !h.types.includes("Public")
      )
        continue;
      add(h.date, h.name, endpoint, "public");
    }
  } catch {
    failures.push("primary");
  }
  // The vendor filters on subdivision. Never store its key in evidence, logs or errors.
  if (key) {
    const base =
      "https://calendarific.com/api/v2/holidays?country=" +
      country +
      "&year=" +
      year +
      (market.length > 2 ? "&location=" + market.toLowerCase() : "");
    try {
      const data = (await read(
        base + "&api_key=" + encodeURIComponent(key),
      )) as { meta: { code: number }; response: { holidays: Regional[] } };
      if (data?.meta?.code !== 200) throw Error();
      for (const h of data.response.holidays) {
        const national = h.type.some((t) =>
          /national holiday|federal holiday/i.test(t),
        );
        const local = h.type.some((t) =>
          /local holiday|state holiday|regional holiday/i.test(t),
        );
        if (local && !national && market.length === 2) continue;
        if (typeof h.states === "string" && h.states !== "All") continue;
        if (
          Array.isArray(h.states) &&
          h.states.length &&
          !h.states.some(
            (s) =>
              s.iso?.toUpperCase() === market ||
              (!s.iso &&
                typeof s.abbrev === "string" &&
                s.abbrev.toUpperCase() === market.split("-")[1]),
          )
        )
          continue;
        add(
          h.date?.iso,
          h.name,
          base,
          national || local ? "public" : "cultural",
          h.description,
        );
      }
    } catch {
      failures.push("secondary");
    }
  }
  if (failures.length && !events.length) throw Error("Incomplete holiday feed");
  return reconcile(events);
}
export function reconcile(rows: Occasion[]) {
  const key = (s: string) =>
    s.normalize("NFKC").toLowerCase().replace(/[’']/g, "").trim();
  const result = new Map<string, Occasion>();
  for (const row of rows) {
    const id = key(row.occasion) + "|" + row.date;
    const previous = result.get(id);
    if (!previous || row.evidenceDate || row.status === "tentative")
      result.set(id, row);
  }
  // Do not choose between inconsistent calendars. Multiple dates from one
  // source may be consecutive days of the same celebration.
  for (const a of result.values())
    for (const b of result.values()) {
      if (
        a.source !== b.source &&
        key(a.occasion) === key(b.occasion) &&
        a.date !== b.date &&
        !a.evidenceDate
      )
        a.status = "unverified";
    }
  return [...result.values()];
}
