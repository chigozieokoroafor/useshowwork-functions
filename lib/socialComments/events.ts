import { createHash } from "node:crypto";
import type { SocialConnection, SocialPlatform } from "@prisma/client";
import { db } from "@/lib/db";

const fields = {
  id: true,
  commentRevision: true,
  commentsSyncedAt: true,
  commentSyncFailedAt: true,
  tokenScopes: true,
  accessTokenExpiresAt: true,
  tikTokMessagingScopes: true,
} as const;

export function commentVersion(
  rows: Pick<SocialConnection, keyof typeof fields>[],
  revision: number,
) {
  const items = rows
    .map((c) =>
      JSON.stringify([
        c.id,
        c.commentRevision,
        c.commentsSyncedAt,
        c.commentSyncFailedAt,
        c.tokenScopes,
        c.accessTokenExpiresAt,
        c.tikTokMessagingScopes,
      ]),
    )
    .sort();
  return createHash("sha256")
    .update(JSON.stringify([revision, items]))
    .digest("hex");
}

// Only invalidations cross the stream. The inbox re-authorizes the full read.
// Rotate the stream regularly to recheck membership and channel access.
export function commentEvents(
  calendarId: string,
  platforms: SocialPlatform[],
  signal: AbortSignal,
) {
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false,
        last = "",
        ticks = 0;
      stop = () => {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      function abort() {
        if (!closed) {
          stop();
          controller.close();
        }
      }
      async function poll() {
        try {
          const [channels, policy] = await Promise.all([
            db.socialConnection.findMany({
              where: {
                calendarId,
                status: "CONNECTED",
                platform: { in: platforms },
              },
              select: fields,
            }),
            db.commentPolicy.findUnique({
              where: { calendarId },
              select: { revision: true },
            }),
          ]);
          if (closed) return;
          const version = commentVersion(channels, policy?.revision ?? 0);
          if (version !== last) {
            controller.enqueue(encoder.encode("data: " + version + "\n\n"));
            last = version;
          } else if (ticks % 6 === 0)
            controller.enqueue(encoder.encode(": heartbeat\n\n"));
          if (++ticks >= 30) return abort();
          timer = setTimeout(poll, 2000);
        } catch {
          abort();
        }
      }
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      void poll();
    },
    cancel() {
      stop();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
