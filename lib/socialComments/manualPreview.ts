import { ReplyRejected } from "./status";
import type { SocialConnection } from "@prisma/client";
import { readMetaCommentThreads, replyToMetaComment } from "./meta";

type Receipt = Awaited<ReturnType<typeof replyToMetaComment>>;
const pending = new Set<string>();
const receipts = new Map<
  string,
  { time: number; replies: Receipt[]; reply?: Receipt; failed?: boolean }
>();

// Bridge provider indexing delays without changing the shared database.
export function previewReceipt(connection: string, comment: string) {
  const key = JSON.stringify([connection, comment]);
  const value = receipts.get(key);
  if (value && Date.now() - value.time < 300_000) return value;
  receipts.delete(key);
}

export async function sendPreviewReply(
  c: SocialConnection,
  post: string,
  comment: string,
  original: string,
  text: string,
  active?: () => boolean,
) {
  if (
    process.env.NODE_ENV !== "development" ||
    process.env.SHOWWORK_READ_ONLY !== "true" ||
    !process.env.SHOWWORK_SHARED_DATA_URL ||
    !["INSTAGRAM", "FACEBOOK"].includes(c.platform)
  )
    throw Error("Manual preview replies are unavailable.");
  const key = JSON.stringify([c.id, comment]);
  const last = previewReceipt(c.id, comment);
  if (
    pending.has(key) ||
    (last &&
      ((!last.reply && !last.failed) ||
        last.replies.some((r) => r.text.trim() === text)))
  )
    throw Error("A reply is already tracked. Check the original post.");
  pending.add(key);
  try {
    const page = await readMetaCommentThreads(c, post).catch(() => null);
    const parent = page?.threads.find((t) => t.id === comment);
    if (
      !parent ||
      parent.hidden ||
      (active &&
        (!active() ||
          parent.replies.length > 0 ||
          (!parent.authorId && !parent.author) ||
          parent.authorId === c.platformAccountId ||
          (!!parent.authorId &&
            parent.authorId === c.instagramLoginSubjectId) ||
          (!!parent.author &&
            parent.author.toLowerCase() === c.username?.toLowerCase()))) ||
      parent.text !== original ||
      parent.replies.some(
        (r) =>
          r.text.trim() === text &&
          ((r.authorId &&
            [c.platformAccountId, c.instagramLoginSubjectId].includes(
              r.authorId,
            )) ||
            (r.author && r.author.toLowerCase() === c.username?.toLowerCase())),
      )
    )
      throw Error("Check the original comment and sync again before replying.");
    for (const [id, value] of receipts)
      if (Date.now() - value.time >= 300_000) receipts.delete(id);
    const receipt: {
      time: number;
      replies: Receipt[];
      reply?: Receipt;
      failed?: boolean;
    } = {
      time: Date.now(),
      replies: last?.replies ?? [],
    };
    receipts.set(key, receipt);
    try {
      receipt.reply = await replyToMetaComment(c, comment, text);
      receipt.replies.push(receipt.reply);
    } catch (error) {
      if (error instanceof ReplyRejected) {
        receipt.failed = true;
        throw error;
      }
      throw Error(
        "Delivery unconfirmed. Check the original post before retrying.",
      );
    }
  } finally {
    pending.delete(key);
  }
}
