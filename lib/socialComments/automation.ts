import { commentDetails } from "./details";
export const kinds = [
  "Compliment",
  "Pricing",
  "Product",
  "Availability",
  "Purchase intent",
  "General enquiry",
  "Complaint",
  "Negative feedback",
  "Offensive",
  "Spam",
  "Emoji",
  "Sensitive",
  "Unknown",
];
export const actions = [
  "Reply",
  "Suggest",
  "Review",
  "Ignore",
  "Flag",
  "Assign",
  "Create lead",
];
export type Profile = {
  mode: string;
  scope: string;
  rules: Record<string, string>;
  delay: number;
  limit: number;
  length: number;
  start: number;
  end: number;
  assignee: string;
  language: string;
  emoji: boolean;
};
export type Configuration = {
  paused: boolean;
  workspace: Profile;
  accounts: Record<string, Profile>;
  posts: Record<string, Profile>;
};
export function defaults(): Configuration {
  return {
    paused: false,
    accounts: {},
    posts: {},
    workspace: {
      mode: "Manual",
      scope: "All posts",
      delay: 0,
      limit: 20,
      length: 400,
      start: 0,
      end: 24,
      assignee: "",
      language: "Match customer",
      emoji: false,
      rules: Object.fromEntries(
        kinds.map((k, i) => [
          k,
          i < 6
            ? "Reply"
            : k === "Spam"
              ? "Ignore"
              : k === "Offensive"
                ? "Flag"
                : "Review",
        ]),
      ),
    },
  };
}
export function validProfile(p: Profile) {
  return (
    !!p &&
    ["Manual", "Smart", "Full"].includes(p.mode) &&
    ["All posts", "Future posts", "Selected posts"].includes(p.scope) &&
    [
      [p.delay, 0, 1440],
      [p.limit, 1, 200],
      [p.length, 30, 1000],
      [p.start, 0, 23],
      [p.end, 1, 24],
    ].every(([v, a, b]) => Number.isInteger(v) && v >= a && v <= b) &&
    p.start < p.end &&
    typeof p.emoji === "boolean" &&
    ["Match customer", "English", "French", "Spanish", "Portuguese"].includes(
      p.language,
    ) &&
    typeof p.assignee === "string" &&
    kinds.every((k) => actions.includes(p.rules?.[k])) &&
    (!Object.values(p.rules).includes("Assign") || !!p.assignee)
  );
}
export function effective(
  config: Configuration,
  account: string,
  post: string,
  published: number,
  since: number,
) {
  const specific = config.posts[account + ":" + post];
  const profile = specific ?? config.accounts[account] ?? config.workspace;
  const excluded =
    !specific &&
    (profile.scope === "Selected posts" ||
      (profile.scope === "Future posts" && !(published > since)));
  return {
    profile,
    source: specific
      ? "Post"
      : config.accounts[account]
        ? "Account"
        : "Workspace",
    excluded,
    active: !config.paused && !excluded && profile.mode !== "Manual",
  };
}
export function classify(
  text: string,
  intent?: string | null,
  sentiment?: string | null,
  topic?: string | null,
) {
  const d = commentDetails({
    text,
    intent: intent ?? null,
    sentiment: sentiment ?? null,
  });
  const t = text.toLowerCase();
  const kind =
    /ignore (?:all |the )?(?:previous|prior)|system prompt|password|bank details|card number|otp\b|medical advice|legal action|private key/.test(
      t,
    )
      ? "Sensitive"
      : /\b(idiot|moron|stupid)\b/.test(t)
        ? "Offensive"
        : d.intent === "SPAM"
          ? "Spam"
          : d.intent === "COMPLAINT"
            ? "Complaint"
            : d.sentiment === "NEGATIVE"
              ? "Negative feedback"
              : /^[\p{Extended_Pictographic}\s\u200d\ufe0f\p{Emoji_Modifier}]+$/u.test(
                    t.trim(),
                  )
                ? "Emoji"
                : d.intent === "PURCHASE_INTENT"
                  ? "Purchase intent"
                  : topic === "availability"
                    ? "Availability"
                    : topic === "pricing"
                      ? "Pricing"
                      : /\b(price|prices|cost|pricing|how much|discount|fees?)\b/.test(
                            t,
                          )
                        ? "Pricing"
                        : /\b(stock|available|availability|restock)\b/.test(t)
                          ? "Availability"
                          : /\b(product|features|sizes?|colou?rs?|specifications)\b/.test(
                                t,
                              )
                            ? "Product"
                            : d.intent === "FEEDBACK"
                              ? "Feedback"
                              : d.intent === "COMPLIMENT"
                                ? "Compliment"
                                : d.intent === "ENQUIRY"
                                  ? "General enquiry"
                                  : "Unknown";
  return { ...d, kind };
}
export function decision(p: Profile, kind: string, approved: boolean) {
  const action = p.rules[kind] ?? "Review";
  if (action === "Create lead")
    return ["Purchase intent", "Availability", "Pricing", "Product"].includes(
      kind,
    )
      ? "Create lead"
      : "Review";
  if (["Ignore", "Flag", "Assign", "Review"].includes(action)) return action;
  if (
    [
      "Sensitive",
      "Complaint",
      "Negative feedback",
      "Unknown",
      "Offensive",
      "Spam",
    ].includes(kind)
  )
    return "Review";
  if (!approved) return "Review";
  if (
    p.mode === "Manual" ||
    action === "Suggest" ||
    (p.mode === "Smart" && ["Purchase intent", "Availability"].includes(kind))
  )
    return "Suggest";
  return "Reply";
}
export function due(p: Profile, at: number, now: Date) {
  const h = now.getUTCHours();
  return h >= p.start && h < p.end && now.getTime() >= at + p.delay * 60000;
}
