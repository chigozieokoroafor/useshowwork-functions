import { setTimeout as delay } from "node:timers/promises";
import { available, prepareYears, refreshNext } from "./cache";
export async function runOccasionWorker(signal: AbortSignal) {
  if (!available()) return;
  let rollover = 0;
  while (!signal.aborted) {
    let wait = 60000;
    try {
      if (Date.now() >= rollover) {
        await prepareYears();
        rollover = Date.now() + 86400000;
      }
      if (await refreshNext()) wait = 2000;
    } catch {
      console.error("OCCASION_REFRESH_FAILED");
    }
    await delay(wait, undefined, { signal }).catch(() => {});
  }
}
