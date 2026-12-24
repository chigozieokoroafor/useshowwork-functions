export type EngageUsage = {
  input_tokens: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens: number;
};

export function engageModel(setting?: string) {
  const model =
    setting ?? (process.env.OPENAI_REPLY_MODEL?.trim() || "gpt-4.1");
  if (model !== "gpt-4.1" && model !== "gpt-4.1-mini")
    throw Error("Invalid Engage reply model");
  return model;
}

export async function engageRequest(
  calendarId: string | undefined,
  platform: string,
  mode: string,
) {
  if (!calendarId) return { model: engageModel() };
  const { db } = await import("@/lib/db");
  const setting = await db.engageModelSetting.findUnique({
    where: { id: "default" },
  });
  const model = engageModel(setting?.model);
  return {
    model,
    async onUsage(status: number, latencyMs: number, usage?: EngageUsage) {
      const inputTokens = usage?.input_tokens,
        outputTokens = usage?.output_tokens;
      const cachedTokens = usage
        ? (usage.input_tokens_details?.cached_tokens ?? 0)
        : undefined;
      // Token-only estimate in billionths of a dollar. Unknown usage stays null.
      const costNanoUsd =
        inputTokens != null && outputTokens != null && cachedTokens != null
          ? BigInt(
              ((inputTokens - cachedTokens) * 400 +
                cachedTokens * 100 +
                outputTokens * 1600) *
                (model === "gpt-4.1" ? 5 : 1),
            )
          : null;
      const data = {
        calendarId,
        platform,
        mode,
        model,
        status,
        latencyMs,
        inputTokens,
        outputTokens,
        cachedTokens,
        costNanoUsd,
      };
      try {
        await db.engageAiUsage.create({ data });
      } catch {
        console.error("ENGAGE_USAGE_WRITE_FAILED", {
          ...data,
          costNanoUsd: costNanoUsd?.toString(),
        });
      }
    },
  };
}
