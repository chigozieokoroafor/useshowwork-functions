import type { SocialConnection } from "@prisma/client";
import { tikTokBusinessRequest } from "@/lib/tiktokMessaging";

export function hasTikTokCommentAccess(connection: {
  tikTokMessagingBusinessId?: string | null;
  tikTokMessagingScopes?: string | null;
}) {
  return (
    process.env.TIKTOK_COMMENTS_ENABLED === "true" &&
    !!connection.tikTokMessagingBusinessId &&
    ["comment.list", "comment.list.manage"].every((scope) =>
      connection.tikTokMessagingScopes?.split(/[\s,]+/).includes(scope),
    )
  );
}

type Entry = {
  comment_id?: string | number;
  parent_comment_id?: string | number;
  create_time?: string | number;
  text?: string;
  status?: string;
  owner?: boolean;
  avatar_url?: string;
  username?: string;
  display_name?: string;
  reply_list?: Entry[];
  replies?: number;
};
type CommentPage = { comments?: Entry[]; cursor?: number; has_more?: boolean };
function identifier(value: string | number | undefined) {
  return typeof value === "string"
    ? value
    : Number.isSafeInteger(value)
      ? String(value)
      : null;
}

function normalize(value: Entry) {
  const id = identifier(value.comment_id);
  const at = new Date(Number(value.create_time) * 1000);
  if (!id || !Number.isFinite(at.getTime()) || value.status !== "PUBLIC")
    return null;
  return {
    avatar: value.avatar_url ?? null,
    owner: value.owner === true,
    id,
    author: value.username || value.display_name || null,
    authorId: null,
    text: (value.text ?? "").slice(0, 8000),
    at: at.toISOString(),
  };
}

async function account(connection: SocialConnection) {
  if (!hasTikTokCommentAccess(connection))
    throw new Error("Reconnect TikTok Business and grant comment access.");
  const { freshTikTokBusinessConnection } =
    await import("@/lib/socialMessaging/tiktok");
  const fresh = await freshTikTokBusinessConnection(connection);
  if (!hasTikTokCommentAccess(fresh))
    throw new Error(
      "TikTok Business comment access changed. Reconnect the account.",
    );
  return {
    token: fresh.tikTokMessagingAccessToken!,
    businessId: fresh.tikTokMessagingBusinessId!,
  };
}

export async function readTikTokCommentThreads(
  connection: SocialConnection,
  postId: string,
  preview = false,
) {
  if (
    preview &&
    (!hasTikTokCommentAccess(connection) ||
      !connection.tikTokMessagingAccessToken ||
      (connection.tikTokMessagingTokenExpiresAt &&
        connection.tikTokMessagingTokenExpiresAt <= new Date()))
  )
    throw Error("TikTok comment access unavailable");
  const { token, businessId } = preview
    ? {
        token: connection.tikTokMessagingAccessToken!,
        businessId: connection.tikTokMessagingBusinessId!,
      }
    : await account(connection);
  const query = {
    business_id: businessId,
    video_id: postId,
    include_replies: "true",
    status: "PUBLIC",
    sort_field: "create_time",
    sort_order: "desc",
    cursor: "0",
  };
  const threads = [];
  for (let page = 0; page < 3; page++) {
    const data = await tikTokBusinessRequest<CommentPage>(
      "/business/comment/list/",
      { token, query },
    );
    if (!Array.isArray(data.comments))
      throw new Error("TikTok did not return a comment list.");
    for (const comment of data.comments) {
      const row = normalize(comment);
      if (!row || comment.owner || comment.parent_comment_id) continue;
      const replies = (comment.reply_list ?? []).flatMap(
        (reply) => normalize(reply) ?? [],
      );
      threads.push({ ...row, replies });
    }
    if (data.has_more === false) return { threads, complete: true };
    if (
      !Number.isSafeInteger(data.cursor) ||
      query.cursor === String(data.cursor)
    )
      break;
    query.cursor = String(data.cursor);
  }
  return { threads, complete: false };
}

export async function hasTikTokCommentReplies(
  connection: SocialConnection,
  postId: string,
  commentId: string,
) {
  const { token, businessId } = await account(connection);
  const data = await tikTokBusinessRequest<CommentPage>(
    "/business/comment/list/",
    {
      token,
      query: {
        business_id: businessId,
        video_id: postId,
        comment_ids: JSON.stringify([commentId]),
        include_replies: "true",
      },
    },
  );
  const parent = data.comments?.find(
    (row) => identifier(row.comment_id) === commentId,
  );
  // Require a fresh, public parent with an explicit zero count before sending automatically.
  return (
    parent?.status !== "PUBLIC" ||
    parent.owner === true ||
    parent.replies !== 0 ||
    !!parent.reply_list?.length
  );
}

export async function replyToTikTokComment(
  connection: SocialConnection,
  postId: string,
  commentId: string,
  text: string,
) {
  const { token, businessId } = await account(connection);
  const data = await tikTokBusinessRequest<{ comment_id?: string | number }>(
    "/business/comment/reply/create/",
    {
      token,
      body: {
        business_id: businessId,
        video_id: postId,
        comment_id: commentId,
        text,
      },
    },
  );
  const id = identifier(data.comment_id);
  if (!id) throw new Error("TikTok did not confirm the reply.");
  return {
    id,
    author: connection.username ?? connection.accountName,
    text,
    at: new Date().toISOString(),
  };
}
