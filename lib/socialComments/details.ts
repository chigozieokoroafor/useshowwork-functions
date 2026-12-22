// Display-only estimates. Never persist these or use them to trigger replies.
export function commentDetails(row: {
  text: string | null;
  sentiment: string | null;
  intent: string | null;
}) {
  const text = row.text?.trim().toLowerCase().replaceAll("’", "'") ?? "";
  if (!text || (row.sentiment && row.intent)) {
    return {
      sentiment: row.sentiment,
      intent: row.intent,
      estimatedFields: "",
    };
  }
  const spam = /\b(buy followers|guaranteed returns|double your money)\b/.test(
    text,
  );
  const negative =
    /\b(not (?:so |very )?(?:good|happy|great|impressed|helpful)|bad|terrible|awful|disappointed|broken|scam|refund|poor service|never arrived|still waiting|doesn't work|not working|hate)\b|😡|👎|🤬/.test(
      text,
    );
  const positive =
    !negative &&
    /\b(wow+|great|amazing|excellent|awesome|beautiful|fantastic|love this|well done|thanks|thank you|brilliant)\b|❤️|😍|👏|🔥|👍|🙌/.test(
      text,
    );
  const buying =
    /\b(?:book|request|schedule|arrange) (?:a |an )?(?:demo|demonstration|appointment|consultation)|\b(?:place (?:an |my )?order|sign me up)\b/.test(
      text,
    ) ||
    /\b(?:i|we) (?:want|need|would like|(?:am|are) interested in) (?:your|this|these|the) (?:services?|products?|packages?|plans?|offer|course|subscription)\b|\b(?:i|we) want to save it\b|\b(?:i'm|we're) interested in (?:your|this|the) (?:services?|products?|plans?)\b|\b(?:can i|i want to|i'd like to) (?:hire|book) you\b/.test(
      text,
    ) ||
    /\b(?:how (?:can|do) i|where (?:can|do) i|i (?:want to|would like to|need to|will)|ready to) (?:buy|order|subscribe|book|purchase|pay)\b|\b(?:send (?:me )?(?:the )?payment link|take my money)\b/.test(
      text,
    );
  const question =
    /[?？]|\b(how much|price|pricing|available|how can|where can|do you|can i)\b/.test(
      text,
    );
  const feedback =
    /\b(please add|suggest|would be better|wish you|consider adding)\b/.test(
      text,
    );

  let intent = "OTHER";
  if (spam) intent = "SPAM";
  else if (negative) intent = "COMPLAINT";
  else if (buying) intent = "PURCHASE_INTENT";
  else if (feedback) intent = "FEEDBACK";
  else if (question) intent = "ENQUIRY";
  else if (positive) intent = "COMPLIMENT";

  return {
    sentiment:
      row.sentiment ||
      (negative ? "NEGATIVE" : positive ? "POSITIVE" : "NEUTRAL"),
    intent: row.intent || intent,
    estimatedFields: [
      !row.sentiment && "Sentiment",
      !row.intent && "Classification and purchase intent",
    ]
      .filter(Boolean)
      .join(", "),
  };
}
