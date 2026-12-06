import type { SocialConnection } from "@prisma/client";
import { hasMetaCommentAccess } from "@/lib/metaCommentScopes";
import { instagramGraphOrigin, usesInstagramLogin } from "@/lib/instagramLoginScopes";

type Comment = {
  id?: string;
  text?: string;
  message?: string;
  timestamp?: string;
  created_time?: string;
  username?: string;
  from?: { id?: string; username?: string; name?: string };
  replies?: Page;
  comments?: Page;
};
type Page = { data?: Comment[]; paging?: { next?: string; cursors?: { after?: string } } };

export function commentProviderReady(connection: SocialConnection) {
  return connection.status === "CONNECTED" && !!connection.accessToken && hasMetaCommentAccess(connection) &&
    (!connection.accessTokenExpiresAt || connection.accessTokenExpiresAt > new Date());
}

function graphUrl(connection: SocialConnection, id: string, edge: string) {
  return new URL(`/${process.env.META_GRAPH_API_VERSION || "v26.0"}/${encodeURIComponent(id)}/${edge}`, instagramGraphOrigin(usesInstagramLogin(connection)));
}

async function graph(connection: SocialConnection, url: URL, message?: string) {
  if (!commentProviderReady(connection)) throw new Error("Reconnect this channel and grant comment access.");
  const response = await fetch(url, {
    method: message === undefined ? "GET" : "POST", redirect: "error", cache: "no-store",
    headers: { Authorization: `Bearer ${connection.accessToken}` },
    ...(message === undefined ? {} : { body: new URLSearchParams({ message }) }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await response.json();
  if (!response.ok || data.error) {
    const metaCode = typeof data.error?.code === "number" ? `, code=${data.error.code}` : "";
    const metaSubcode = typeof data.error?.error_subcode === "number" ? `, subcode=${data.error.error_subcode}` : "";
    const detail = typeof data.error?.message === "string" ? `: ${data.error.message.replaceAll(connection.accessToken ?? "", "[redacted]").slice(0, 200)}` : "";
    throw new Error(`Meta could not ${message === undefined ? "load comments" : "confirm the reply"} (HTTP ${response.status}${metaCode}${metaSubcode})${detail}`);
  }
  return data;
}

function normalize(comment: Comment) {
  const date = new Date(comment.timestamp ?? comment.created_time ?? "");
  if (!comment.id || !Number.isFinite(date.getTime())) return null;
  return { id: comment.id, author: comment.username || comment.from?.username || comment.from?.name || null,
    authorId: comment.from?.id ?? null, text: (comment.text ?? comment.message ?? "").slice(0, 8000), at: date.toISOString() };
}

export async function readMetaCommentThreads(connection: SocialConnection, postId: string) {
  const facebook = connection.platform === "FACEBOOK";
  const replyEdge = facebook ? "comments" : "replies";
  const fields = facebook ? "id,message,created_time,from" : "id,text,timestamp,username,from";
  const url = graphUrl(connection, postId, "comments");
  url.searchParams.set("fields", `${fields},${replyEdge}.limit(25){${fields}}`);
  if (facebook) url.searchParams.set("filter", "toplevel");
  url.searchParams.set("limit", "50");
  const threads = [];
  let complete = false;
  for (let index = 0; index < 3; index++) {
    const page = await graph(connection, url) as Page;
    for (const value of page.data ?? []) {
      const parent = normalize(value);
      if (!parent) continue;
      const replyPage = value[replyEdge];
      const replies = (replyPage?.data ?? []).flatMap(comment => normalize(comment) ?? []);
      threads.push({ ...parent, replies });
    }
    if (!page.paging?.next) { complete = true; break; }
    const cursor = page.paging.cursors?.after;
    if (!cursor) break;
    url.searchParams.set("after", cursor);
  }
  return { threads, complete };
}

export async function replyToMetaComment(connection: SocialConnection, commentId: string, text: string) {
  const edge = connection.platform === "FACEBOOK" ? "comments" : "replies";
  const result = await graph(connection, graphUrl(connection, commentId, edge), text);
  if (typeof result.id !== "string" || !result.id) throw new Error("Meta did not confirm the reply.");
  return { id: result.id, author: connection.username ?? connection.accountName, text, at: new Date().toISOString() };
}

export async function hasMetaCommentReplies(connection: SocialConnection, commentId: string) {
  const url = graphUrl(connection, commentId, connection.platform === "FACEBOOK" ? "comments" : "replies");
  url.searchParams.set("fields", "id");
  url.searchParams.set("limit", "1");
  const result = await graph(connection, url) as Page;
  if (!Array.isArray(result.data)) throw new Error("Meta did not confirm the current replies.");
  return result.data.length > 0;
}
