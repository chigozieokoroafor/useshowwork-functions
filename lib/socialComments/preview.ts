import type { SocialConnection, SocialPostComment } from "@prisma/client";
import { previewInstagramMedia, readMetaCommentThreads } from "./meta";
import { readTikTokCommentThreads } from "./tiktok";

type Page =
  | Awaited<ReturnType<typeof readMetaCommentThreads>>
  | Awaited<ReturnType<typeof readTikTokCommentThreads>>;
type Snapshot = { page: Page; time: number };
const snapshots = new Map<string, Snapshot>();
const pending = new Map<string, Promise<Snapshot>>();
const ttl = 300_000;

function fetchPage(
  c: SocialConnection,
  id: string,
  key: string,
  manual: boolean,
) {
  const cached = snapshots.get(key);
  if (cached && Date.now() - cached.time < (manual ? 15000 : ttl))
    return Promise.resolve(cached);
  const inflight = pending.get(key);
  if (inflight) return inflight;
  const request = (
    c.platform === "TIKTOK"
      ? readTikTokCommentThreads(c, id, true)
      : readMetaCommentThreads(c, id)
  )
    .then((page) => {
      const value = { page, time: Date.now() };
      snapshots.set(key, value);
      if (snapshots.size > 120)
        snapshots.delete(snapshots.keys().next().value!);
      return value;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

// Only called for server-selected posts on an eligible connection. No persistence,
// token refresh, AI processing, or dispatch through the publishing worker.
export async function previewThreads(
  c: SocialConnection,
  ids: string[],
  manual: boolean,
) {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.SHOWWORK_READ_ONLY !== "true"
  )
    throw Error("Local preview required");
  const pages = new Map<string, Snapshot>();
  const key = (id: string) =>
    JSON.stringify([c.calendarId, c.id, c.platformAccountId, id]);
  for (const [k, v] of snapshots)
    if (Date.now() - v.time >= ttl) snapshots.delete(k);
  for (const id of ids) {
    const cached = snapshots.get(key(id));
    if (cached) pages.set(id, cached);
  }
  let failed = 0;
  const queue = ids.slice(0, 12);
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const id = queue.shift()!;
        try {
          pages.set(id, await fetchPage(c, id, key(id), manual));
        } catch {
          failed++;
        }
      }
    }),
  );
  return { pages, failed };
}

export function mergePreview<T extends SocialPostComment>(
  c: SocialConnection,
  id: string,
  page: Page,
  stored: T[],
  from: string | null,
  to: string | null,
) {
  const byId = new Map(stored.map((r) => [r.providerCommentId, r]));
  const rows: SocialPostComment[] = [];
  for (const thread of page.threads) {
    const date = new Date(thread.at);
    if (
      (from && date < new Date(from)) ||
      (to && date >= new Date(to)) ||
      thread.authorId === c.platformAccountId ||
      (thread.authorId && thread.authorId === c.instagramLoginSubjectId) ||
      (c.platform === "INSTAGRAM" &&
        thread.author &&
        thread.author.toLowerCase() === c.username?.toLowerCase())
    )
      continue;
    const old = byId.get(thread.id);
    byId.delete(thread.id);
    const unchanged = old?.text === thread.text;
    rows.push({
      id: old?.id ?? JSON.stringify([c.id, id, thread.id]),
      providerCommentId: thread.id,
      platformPostId: id,
      socialConnectionId: c.id,
      author: thread.author,
      text: thread.text,
      commentedAt: date,
      avatar: thread.avatar,
      originalUrl: "originalUrl" in thread ? thread.originalUrl : null,
      hidden: "hidden" in thread && !!thread.hidden,
      liked: "liked" in thread && !!thread.liked,
      replies: thread.replies,
      sentReply: old?.sentReply ?? null,
      sendState: old?.sendState ?? "NONE",
      intent: unchanged ? old.intent : null,
      sentiment: unchanged ? old.sentiment : null,
      topic: unchanged ? old.topic : null,
      requiresReview: old?.requiresReview ?? false,
      knowledgeVersion: null,
      automatic: false,
      autoReplyAllowed: false,
      suggestedReply: null,
      assignedTo: null,
      resolvedAt: null,
      leadId: null,
      replyBy: null,
    });
  }
  if (!page.complete) rows.push(...byId.values());
  return rows.map((r) => ({ ...r, lead: null, notes: [] }));
}

type Media = Awaited<ReturnType<typeof previewInstagramMedia>>;
const lists = new Map<string, { time: number; media: Promise<Media> }>();
export function previewMedia(c: SocialConnection, manual: boolean) {
  const key = JSON.stringify([c.calendarId, c.id, c.platformAccountId]);
  const cached = lists.get(key);
  if (cached && Date.now() - cached.time < (manual ? 15000 : ttl))
    return cached;
  const media = previewInstagramMedia(c).catch((e) => {
    lists.delete(key);
    throw e;
  });
  const list = { time: Date.now(), media };
  lists.set(key, list);
  if (lists.size > 20) lists.delete(lists.keys().next().value!);
  return list;
}
