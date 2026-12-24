export const followUpKinds = {
  pricing: "Enquire about pricing",
  quotation: "Receive a quotation",
  interest: "Express product interest",
  booking: "Have an incomplete booking",
  payment: "Have an unconfirmed payment",
} as const;

export type FollowUpKind = keyof typeof followUpKinds;
export type FollowUpPolicy = {
  enabled: boolean;
  enquiries: FollowUpKind[];
  delayHours: number;
  maxPerEnquiry: number;
  businessHoursOnly: boolean;
};
export const followUpDelays = [10 / 60, 0.25, 0.5, 1, 2, 4, 24] as const;
export function followUpDelayLabel(hours: number) {
  if (hours < 1) return `${Math.round(hours * 60)} minutes`;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export const enabledFollowUpKinds = ["pricing", "quotation", "interest"] as const;
export const defaultFollowUpPolicy: FollowUpPolicy = {
  enabled: false,
  enquiries: [...enabledFollowUpKinds],
  delayHours: 2,
  maxPerEnquiry: 1,
  businessHoursOnly: true,
};

export function parseFollowUpPolicy(value: unknown): FollowUpPolicy | null {
  if (!value || typeof value !== "object") return null;
  const { enabled, enquiries, delayHours, maxPerEnquiry, businessHoursOnly } = value as FollowUpPolicy;
  if (typeof enabled !== "boolean" || typeof businessHoursOnly !== "boolean" ||
    !Array.isArray(enquiries) || enquiries.some(kind => !enabledFollowUpKinds.some(available => available === kind)) ||
    (enabled && enquiries.length === 0) || !followUpDelays.some(delay => delay === delayHours) || ![1, 2, 3].includes(maxPerEnquiry)) return null;
  return { enabled, enquiries: [...new Set(enquiries)], delayHours, maxPerEnquiry, businessHoursOnly };
}

export function optsOutOfFollowUps(text: string) {
  return /\b(?:no (?:more |need (?:to |for )?)?(?:follow[ -]?ups?|reminders?|messages?)|(?:don['’]?t|do not|please stop|stop) (?:follow[ -]?up|send (?:me )?(?:any )?(?:reminders?|follow[ -]?ups?)|reach out|text me|ping me|check (?:back|in))|leave me alone|unsubscribe|opt[ -]?out)\b/i.test(text) || /^\s*(?:stop|unsubscribe|opt[ -]?out)\s*[.!]?\s*$/i.test(text) ||
    /\b(?:stop (?:following up|messaging me|contacting me)|don['’]?t (?:message|contact|follow up with) me|do not (?:message|contact|follow up with) me|remove me from)\b/i.test(text);
}

const ineligible = /\b(?:stop|unsubscribe|opt.?out|not interested|no longer interested|no thanks|already (?:paid|bought|ordered|booked)|payment (?:sent|confirmed|received)|ordered successfully|completed (?:my |the )?(?:purchase|booking|payment)|complaint|refund|scam|fraud|dispute|charged twice|broken|wrong item|missing order|speak (?:with|to) (?:a |your )?(?:human|person|agent)|get back to you|later|next week)\b/i;
const money = /(?:₦|\bNGN\s*|\$|£|€)\s*\d|\b\d[\d,.]*\s*(?:naira|ngn)\b/i;
const priceRequest = /\b(?:price|pricing|how much|cost|rate|quote|quotation)\b/i;
const nonSalesReply = /\b(?:i (?:can't|cannot|don’t|don't)|can't confirm|cannot confirm|unable to|need to check|out of stock|not available|team needs to|speak with|connect me|human|our team)\b/i;

export function classifyFollowUp(customer: string, reply: string, intent?: FollowUpKind | null) {
  if (optsOutOfFollowUps(customer) || ineligible.test(customer) || ineligible.test(reply) || nonSalesReply.test(reply)) return null;
  if (intent === null) return null;
  if (intent === "quotation" && money.test(reply)) return "quotation";
  if (intent === "pricing" && money.test(reply)) return "pricing";
  if (intent === "interest") return "interest";
  if (money.test(reply) && /\b(?:quote|quotation|estimate)\b/i.test(reply)) return "quotation";
  if (priceRequest.test(customer) && money.test(reply)) return "pricing";
  if (/\b(?:i(?: am|'m) interested (?:in|to)|i (?:want|would like|need) to (?:buy|order|get)|i(?:'d| would) like to (?:buy|order|get))\b/i.test(customer)) return "interest";
  return null;
}

export function followUpText(kind: string, step = 1): string {
  if (step === 2) return "Would a quick comparison help you decide?";
  if (step >= 3) return "I’ll leave it here for now. We can pick this up whenever you’re ready.";
  if (kind === "quotation") return "Does the quote cover what you had in mind?";
  if (kind === "pricing") return "How does that price fit your budget?";
  return "Are you still considering this?";
}
