import { ReplyRejected } from "./status";
import type { SocialConnection } from "@prisma/client";
import { hasMetaCommentAccess } from "@/lib/metaCommentScopes";
import {
  instagramGraphOrigin,
  usesInstagramLogin,
} from "@/lib/instagramLoginScopes";

type Comment = {
  id?: string;
  text?: string;
  message?: string;
  timestamp?: string;
  created_time?: string;
  username?: string;
  permalink_url?: string;
  is_hidden?: boolean;
  user_likes?: boolean;
  from?: {
    picture?: { data?: { url?: string } };
    id?: string;
    username?: string;
    name?: string;
  };
  replies?: Page;
  comments?: Page;
};
type Page = {
  data?: Comment[];
  paging?: { next?: string; cursors?: { after?: string } };
};

export function commentProviderReady(connection: SocialConnection) {
  return (
    connection.status === "CONNECTED" &&
    !!connection.accessToken &&
    hasMetaCommentAccess(connection) &&
    (!connection.accessTokenExpiresAt ||
      connection.accessTokenExpiresAt > new Date())
  );
}

function graphUrl(connection: SocialConnection, id: string, edge: string) {
  return new URL(
    `/${process.env.META_GRAPH_API_VERSION || "v26.0"}/${encodeURIComponent(id)}/${edge}`,
    instagramGraphOrigin(usesInstagramLogin(connection)),
  );
}

async function graph(connection: SocialConnection, url: URL, message?: string) {
  if (!commentProviderReady(connection))
    throw new Error("Reconnect this channel and grant comment access.");
  const response = await fetch(url, {
    method: message === undefined ? "GET" : "POST",
    redirect: "error",
    cache: "no-store",
    headers: { Authorization: `Bearer ${connection.accessToken}` },
    ...(message === undefined
      ? {}
      : { body: new URLSearchParams({ message }) }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    const metaCode =
      typeof data.error?.code === "number" ? `, code=${data.error.code}` : "";
    const metaSubcode =
      typeof data.error?.error_subcode === "number"
        ? `, subcode=${data.error.error_subcode}`
        : "";
    const detail =
      typeof data.error?.message === "string"
        ? `: ${data.error.message.replaceAll(connection.accessToken ?? "", "[redacted]").slice(0, 200)}`
        : "";
    if (
      message !== undefined &&
      [400, 401, 403, 404, 422].includes(response.status) &&
      data.error
    )
      throw new ReplyRejected(
        "Meta rejected the reply. Check channel access and the original comment.",
      );
    throw new Error(
      `Meta could not ${message === undefined ? "load comments" : "confirm the reply"} (HTTP ${response.status}${metaCode}${metaSubcode})${detail}`,
    );
  }
  return data;
}

function normalize(comment: Comment) {
  const date = new Date(comment.timestamp ?? comment.created_time ?? "");
  if (!comment.id || !Number.isFinite(date.getTime())) return null;
  return {
    avatar: comment.from?.picture?.data?.url ?? null,
    originalUrl: comment.permalink_url ?? null,
    hidden: comment.is_hidden ?? null,
    liked: comment.user_likes ?? null,
    id: comment.id,
    author:
      comment.username || comment.from?.username || comment.from?.name || null,
    authorId: comment.from?.id ?? null,
    text: (comment.text ?? comment.message ?? "").slice(0, 8000),
    at: date.toISOString(),
  };
}

export async function readMetaCommentThreads(
  connection: SocialConnection,
  postId: string,
) {
  const facebook = connection.platform === "FACEBOOK";
  const replyEdge = facebook ? "comments" : "replies";
  const fields = facebook
    ? "id,message,created_time,from"
    : "id,text,timestamp,username,from";
  const url = graphUrl(connection, postId, "comments");
  url.searchParams.set(
    "fields",
    `${facebook ? "id,message,created_time,from{id,name,picture},permalink_url,is_hidden,user_likes" : fields},${replyEdge}.limit(25){${fields}}`,
  );
  if (facebook) url.searchParams.set("filter", "toplevel");
  url.searchParams.set("limit", "50");
  const threads = [];
  let complete = false;
  for (let index = 0; index < 3; index++) {
    let page: Page;
    try {
      page = (await graph(connection, url)) as Page;
    } catch (error) {
      if (!facebook || index !== 0) throw error;
      url.searchParams.set(
        "fields",
        `${fields},${replyEdge}.limit(25){${fields}}`,
      );
      page = (await graph(connection, url)) as Page;
    }
    if (!Array.isArray(page.data)) throw Error("Incomplete Meta response");
    for (const value of page.data ?? []) {
      const parent = normalize(value);
      if (!parent) continue;
      const replyPage = value[replyEdge];
      const replies = (replyPage?.data ?? []).flatMap(
        (comment) => normalize(comment) ?? [],
      );
      threads.push({ ...parent, replies });
    }
    if (!page.paging?.next) {
      complete = true;
      break;
    }
    const cursor = page.paging.cursors?.after;
    if (!cursor) break;
    url.searchParams.set("after", cursor);
  }
  return { threads, complete };
}

export async function replyToMetaComment(
  connection: SocialConnection,
  commentId: string,
  text: string,
) {
  const edge = connection.platform === "FACEBOOK" ? "comments" : "replies";
  const result = await graph(
    connection,
    graphUrl(connection, commentId, edge),
    text,
  );
  if (typeof result.id !== "string" || !result.id)
    throw new Error("Meta did not confirm the reply.");
  return {
    id: result.id,
    author: connection.username ?? connection.accountName,
    text,
    at: new Date().toISOString(),
  };
}

export async function hasMetaCommentReplies(
  connection: SocialConnection,
  commentId: string,
) {
  const url = graphUrl(
    connection,
    commentId,
    connection.platform === "FACEBOOK" ? "comments" : "replies",
  );
  url.searchParams.set("fields", "id");
  url.searchParams.set("limit", "1");
  const result = (await graph(connection, url)) as Page;
  if (!Array.isArray(result.data))
    throw new Error("Meta did not confirm the current replies.");
  return result.data.length > 0;
}

export async function moderateMeta(
  connection: SocialConnection,
  id: string,
  action: string,
) {
  const facebook = connection.platform === "FACEBOOK";
  const like = action === "like" || action === "unlike";
  if (
    !commentProviderReady(connection) ||
    (!facebook && connection.platform !== "INSTAGRAM") ||
    !["hide", "unhide", "delete", "like", "unlike"].includes(action) ||
    (!facebook && like) ||
    !/^[\d_]+$/.test(id)
  )
    throw Error("Unsupported comment action");
  const url = graphUrl(connection, id, like ? "likes" : "");
  if (!like) url.pathname = url.pathname.replace(/\/$/, "");
  const remove = action === "delete" || action === "unlike";
  const response = await fetch(url, {
    method: remove ? "DELETE" : "POST",
    redirect: "error",
    cache: "no-store",
    headers: { Authorization: "Bearer " + connection.accessToken },
    ...(!remove && !like
      ? {
          body: new URLSearchParams({
            [facebook ? "is_hidden" : "hide"]: String(action === "hide"),
          }),
        }
      : {}),
    signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || !(result === true || result?.success === true))
    throw Error("Moderation unconfirmed");
}

// Read the current media list without starting the reporting worker.
export async function previewInstagramMedia(connection: SocialConnection) {
  if (connection.platform !== "INSTAGRAM" || !commentProviderReady(connection))
    throw Error("Instagram access required");
  const url = graphUrl(connection, connection.platformAccountId, "media");
  url.searchParams.set("limit", "60");
  url.searchParams.set(
    "fields",
    "id,timestamp,caption,permalink,comments_count,thumbnail_url,media_type,media_url,like_count",
  );
  const result = await graph(connection, url);
  if (!Array.isArray(result.data)) throw Error("Incomplete media list");
  return (
    result.data as {
      id: string;
      timestamp: string;
      caption?: string;
      permalink?: string;
      comments_count?: number;
      like_count?: number;
      thumbnail_url?: string;
      media_url?: string;
      media_type?: string;
    }[]
  )
    .filter((m) => m.id && Number.isFinite(Date.parse(m.timestamp)))
    .slice(0, 60)
    .map((m) => ({
      platformPostId: m.id,
      publishedAt: new Date(m.timestamp),
      caption: m.caption ?? null,
      permalink: m.permalink ?? null,
      commentThumbnail:
        m.thumbnail_url ??
        (m.media_type === "VIDEO" ? null : (m.media_url ?? null)),
      likes: m.like_count ?? null,
      comments: m.comments_count,
    }));
}
