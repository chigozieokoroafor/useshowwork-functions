// Keep the refresh window shorter than a two-hour grant, including on a second concurrent read.
export function refreshWindowMs(platform: string) {
  return platform === "TIKTOK" ? 30 * 60_000 : 60_000;
}
