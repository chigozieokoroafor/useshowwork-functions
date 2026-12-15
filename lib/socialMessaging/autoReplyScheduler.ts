import { processSocialInboxAutoReplies } from "./autoReply";

export interface AutoReplyTriggerResult {
  mode: "http" | "direct";
  summary: unknown;
}

/**
 * Triggers the social inbox auto-reply, automatic follow-up, and WhatsApp coexistence sync pipeline.
 * Primary: Authenticated POST to /api/cron/social-inbox-auto-replies using CRON_SECRET
 *          (runs auto-replies, automatic follow-ups, and WhatsApp sync jobs on the web app).
 * Fallback: Direct in-process processSocialInboxAutoReplies().
 */
export async function triggerSocialInboxAutoReplies(): Promise<AutoReplyTriggerResult> {
  const secret = process.env.CRON_SECRET?.trim();
  const rawBaseUrl =
    process.env.INTERNAL_APP_URL ||
    process.env.APP_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://useshowwork.com";
  const baseUrl = rawBaseUrl.replace(/\/+$/, "");

  if (secret) {
    const endpoint = `${baseUrl}/api/cron/social-inbox-auto-replies`;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 280_000);

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res.ok) {
        const summary = await res.json().catch(() => ({ ok: true }));
        return { mode: "http", summary };
      }

      console.warn(
        `[InboxAutoReplies] /api/cron/social-inbox-auto-replies responded with HTTP ${res.status}. Falling back to direct execution...`
      );
    } catch (err) {
      console.warn(
        `[InboxAutoReplies] HTTP request to ${endpoint} failed (${err instanceof Error ? err.message : String(err)}). Falling back to direct execution...`
      );
    }
  } else {
    console.warn(
      "[InboxAutoReplies] CRON_SECRET is not configured in worker environment. Falling back to direct execution..."
    );
  }

  const summary = await processSocialInboxAutoReplies();
  return { mode: "direct", summary };
}
