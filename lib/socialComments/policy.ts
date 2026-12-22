// A channel grant alone does not authorise sending comment content to an AI provider.
export function commentAI(platform: string) {
  return (
    ["INSTAGRAM", "FACEBOOK", "TIKTOK"].includes(platform) &&
    !!process.env.OPENAI_API_KEY &&
    (process.env.COMMENT_AI_APPROVED_PLATFORMS ?? "")
      .split(",")
      .map((v) => v.trim())
      .includes(platform)
  );
}
export const categories = [
  "ENQUIRY",
  "COMPLAINT",
  "COMPLIMENT",
  "PURCHASE_INTENT",
  "FEEDBACK",
  "SPAM",
  "OTHER",
];
export const sentiments = ["POSITIVE", "NEUTRAL", "NEGATIVE"];
export function postOrder<
  T extends { publishedAt: Date | null; platformPostId: string | null },
>(
  published: T[],
  imported: Array<{ publishedAt: Date; platformPostId: string }>,
) {
  const rows = [...published, ...imported].sort(
    (a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0),
  );
  return [...new Set(rows.flatMap((p) => p.platformPostId ?? []))].slice(0, 8);
}
