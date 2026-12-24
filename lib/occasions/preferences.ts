export type Preferences = {
  market: string;
  priorities: string[];
  exclude: string[];
  international: boolean;
  publicHolidays: boolean;
};
export type Occasion = {
  date: string;
  occasion: string;
  source: string;
  status: "confirmed" | "tentative" | "unverified";
  kind: "public" | "cultural";
  evidenceDate?: string;
};
export const contextPrefix = "SHOWWORK_OCCASIONS_V1 ";
export type OccasionContext = Preferences & {
  events: Occasion[];
  excludedDomains: string[];
};
export const markets = (() => {
  const names = new Intl.DisplayNames(["en"], {
    type: "region",
    fallback: "none",
  });
  const result: { code: string; name: string }[] = [];
  for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ")
    for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const code = a + b;
      if (
        /^(EU|EZ|UN|ZZ|XA|XB|QO|UK|YU|SU|AN|BU|DD|TP|ZR|CS|FX|YD|QU)$/.test(
          code,
        )
      )
        continue;
      const name = names.of(code);
      if (name) result.push({ code, name });
    }
  return result.sort((a, b) => a.name.localeCompare(b.name, "en"));
})();
export function preferences(input: unknown): Preferences {
  const value = input as Preferences;
  const market =
    typeof value?.market === "string" ? value.market.trim().toUpperCase() : "";
  if (
    !/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(market) ||
    !markets.some((m) => m.code === market.slice(0, 2))
  )
    throw Error("Choose a country and a valid subdivision code.");
  const terms = (list: unknown) => {
    if (
      !Array.isArray(list) ||
      list.length > 15 ||
      list.some(
        (t) => typeof t !== "string" || t.length > 60 || /[\x00-\x1f]/.test(t),
      )
    )
      throw Error("Use up to 15 short occasion names per list.");
    return [...new Set(list.map((t) => t.trim()).filter(Boolean))];
  };
  if (
    typeof value.publicHolidays !== "boolean" ||
    typeof value.international !== "boolean"
  )
    throw Error("Choose the occasion categories.");
  return {
    market,
    priorities: terms(value.priorities),
    exclude: terms(value.exclude),
    publicHolidays: value.publicHolidays,
    international: value.international,
  };
}
export function excluded(name: string, terms: string[]) {
  const norm = (s: string) =>
    s.normalize("NFKC").toLowerCase().replace(/[’']/g, "");
  return terms.some((term) => norm(name).includes(norm(term)));
}
