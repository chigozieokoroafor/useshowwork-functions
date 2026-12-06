import { hasTikTokCommentAccess, readTikTokCommentThreads, hasTikTokCommentReplies, replyToTikTokComment } from "./tiktok";
import { canPreviewWorkspaceComments } from "@/lib/metaCommentScopes";
import type { SocialConnection, SocialPostComment } from "@prisma/client";
import { db } from "@/lib/db";
import { canUseCalendarFeature } from "@/lib/calendarPermissions";
import { consumeCalendarAiGeneration } from "@/lib/contentWorkspaceUsage";
import { getBusinessKnowledgeContext } from "@/lib/knowledge/context";
import { analyzePublicPostComments } from "@/lib/openai";
import { isSensitiveMessage, maskSensitiveText } from "@/lib/socialMessaging/safety";
import { requiredHandoffReason } from "@/lib/socialMessaging/handoff";
import { commentProviderReady, hasMetaCommentReplies, readMetaCommentThreads, replyToMetaComment } from "./meta";

function unanswered(comment: SocialPostComment) {
  return Array.isArray(comment.replies) && !comment.replies.length && comment.sendState === "NONE";
}

export function publicCommentProviderReady(connection: SocialConnection) {
  return connection.platform === "TIKTOK"
    ? connection.status === "CONNECTED" && !!connection.tikTokMessagingAccessToken && hasTikTokCommentAccess(connection)
    : commentProviderReady(connection);
}

export async function sendSocialPostComment(comment: SocialPostComment, connection: SocialConnection, text: string, autoSince?: Date) {
  if (!publicCommentProviderReady(connection)) throw new Error("Reconnect this channel and grant comment access.");
  if (!(await canPreviewWorkspaceComments(connection.calendarId))) throw new Error("Comment preview is unavailable.");
  if (isSensitiveMessage(text)) throw new Error("Remove sensitive details before sending a public reply.");
  // A lost provider acknowledgment must not cause a second public reply.
  const claimed = await db.socialPostComment.updateMany({
    where: { id: comment.id, sendState: "NONE", text: comment.text, ...(autoSince ? { replies: { equals: [] }, autoReplyAllowed: true, suggestedReply: text } : {}) },
    data: { sendState: "SENDING" },
  });
  if (!claimed.count) throw new Error("A reply is already tracked. Check the post before trying again.");

  let current: SocialConnection;
  try {
    current = await db.socialConnection.findUniqueOrThrow({ where: { id: connection.id } });
    if (current.accessToken !== connection.accessToken || current.status !== "CONNECTED" ||
      current.tikTokMessagingBusinessId !== connection.tikTokMessagingBusinessId) {
      await db.socialPostComment.update({ where: { id: comment.id }, data: { sendState: "NONE" } });
      throw new Error("Connection changed. Refresh the comments.");
    }
    if (autoSince) {
      const alreadyAnswered = current.platform === "TIKTOK"
        ? await hasTikTokCommentReplies(current, comment.platformPostId, comment.providerCommentId)
        : await hasMetaCommentReplies(current, comment.providerCommentId);
      const published = await db.publishedSocialPost.findFirst({
        where: {
          socialConnectionId: current.id, platformPostId: comment.platformPostId, status: "PUBLISHED",
          calendarPost: { deletedAt: null },
        }, select: { calendarPost: { select: { commentAutoReplySince: true } } },
      });
      const enabled = published ? published.calendarPost.commentAutoReplySince
        : (await db.socialAccountPost.findFirst({
          where: { socialConnectionId: current.id, platformPostId: comment.platformPostId },
          select: { commentAutoReplySince: true },
        }))?.commentAutoReplySince;
      if (enabled?.getTime() !== autoSince.getTime() || alreadyAnswered) {
        await db.socialPostComment.update({ where: { id: comment.id }, data: { sendState: "NONE" } });
        return;
      }
    }
  } catch (error) {
    await db.socialPostComment.updateMany({ where: { id: comment.id, sendState: "SENDING" }, data: { sendState: "NONE" } });
    throw error;
  }

  try {
    const reply = connection.platform === "TIKTOK"
      ? await replyToTikTokComment(current, comment.platformPostId, comment.providerCommentId, text)
      : await replyToMetaComment(connection, comment.providerCommentId, text);
    await db.socialPostComment.update({ where: { id: comment.id }, data: { sendState: "SENT", sentReply: reply, requiresReview: false } });
  } catch {
    await db.socialPostComment.updateMany({ where: { id: comment.id, sendState: "SENDING" }, data: { sendState: "UNKNOWN", requiresReview: true } });
    throw new Error("The channel did not confirm delivery. Check the post for the reply before sending another.");
  }
}

export async function syncSocialPostComments(connection: SocialConnection, onlyPostId?: string) {
  if (!publicCommentProviderReady(connection) || !(await canPreviewWorkspaceComments(connection.calendarId))) return { synced: 0, failed: 0 };
  if (connection.platform === "TIKTOK") {
    const { freshTikTokBusinessConnection } = await import("@/lib/socialMessaging/tiktok");
    try { connection = await freshTikTokBusinessConnection(connection); }
    catch { return { synced: 0, failed: 1 }; }
    if (!publicCommentProviderReady(connection)) return { synced: 0, failed: 1 };
  }
  const [published, imported] = await Promise.all([
    db.publishedSocialPost.findMany({
      where: { socialConnectionId: connection.id, status: "PUBLISHED", platformPostId: onlyPostId ?? { not: null }, calendarPost: { deletedAt: null } },
      select: { platformPostId: true, calendarPost: { select: { commentAutoReplySince: true } } },
      orderBy: { publishedAt: "desc" }, take: 8,
    }),
    db.socialAccountPost.findMany({
      where: { socialConnectionId: connection.id, ...(onlyPostId ? { platformPostId: onlyPostId } : {}) },
      select: { platformPostId: true, commentAutoReplySince: true }, orderBy: { publishedAt: "desc" }, take: 8,
    }),
  ]);
  const postIds = [...new Set([...published, ...imported].flatMap(post => post.platformPostId ?? []))].slice(0, 8);
  let synced = 0;
  let failed = 0;
  const fresh = new Map<string, { row: SocialPostComment; since?: Date; noReplies: boolean }>();
  for (const platformPostId of postIds) {
    try {
      const { threads, complete } = connection.platform === "TIKTOK"
        ? await readTikTokCommentThreads(connection, platformPostId)
        : await readMetaCommentThreads(connection, platformPostId);
      const linked = published.find(post => post.platformPostId === platformPostId);
      const since = (linked ? linked.calendarPost.commentAutoReplySince :
        imported.find(post => post.platformPostId === platformPostId)?.commentAutoReplySince) ?? undefined;
      for (const thread of threads) {
        if (thread.authorId === connection.platformAccountId ||
          thread.authorId && thread.authorId === connection.instagramLoginSubjectId ||
          connection.platform === "INSTAGRAM" && thread.author && thread.author.toLowerCase() === connection.username?.toLowerCase()) continue;
        const key = { socialConnectionId: connection.id, platformPostId, providerCommentId: thread.id };
        const data = { author: thread.author, text: thread.text, replies: thread.replies, commentedAt: new Date(thread.at) };
        await db.socialPostComment.updateMany({
          where: { ...key, text: { not: data.text }, sendState: "NONE" },
          data: { ...data, intent: null, sentiment: null, topic: null, suggestedReply: null, autoReplyAllowed: false, requiresReview: false },
        });
        const row = await db.socialPostComment.upsert({
          where: { socialConnectionId_platformPostId_providerCommentId: key }, create: { ...key, ...data }, update: data,
        });
        fresh.set(row.id, { row, since, noReplies: !thread.replies.length });
      }
      if (complete) await db.socialPostComment.deleteMany({
        where: { socialConnectionId: connection.id, platformPostId, providerCommentId: { notIn: threads.map(thread => thread.id) }, sendState: "NONE" },
      });
      synced++;
    } catch (error) {
      console.warn("Social post comment sync failed", {
        platform: connection.platform,
        connectionId: connection.id,
        platformPostId,
        reason: error instanceof Error ? error.message.slice(0, 250) : "Unknown error",
      });
      failed++;
    }
  }

  const candidates = [...fresh.values()].filter(({ row }) => !row.intent && row.text.trim()).slice(0, 12);
  if (candidates.length) try {
    const quota = await consumeCalendarAiGeneration(connection.calendarId);
    if (quota.allowed) {
      const knowledge = await getBusinessKnowledgeContext(connection.calendarId, candidates.map(({ row }) => maskSensitiveText(row.text)).join("\n").slice(0, 4000), "reply");
      const normalizedKnowledge = knowledge.replace(/\s+/g, " ");
      const analyses = await analyzePublicPostComments({
        knowledge,
        comments: candidates.map(({ row }) => ({ id: row.id, text: maskSensitiveText(row.text).slice(0, 700) })),
      });
      for (const candidate of candidates) {
        const { row } = candidate;
        const analysis = analyses.find(item => item.id === row.id);
        if (!analysis) continue;
        const draft = analysis.reply.trim().slice(0, 1000);
        const sensitive = isSensitiveMessage(row.text) || isSensitiveMessage(draft) || !!requiredHandoffReason(row.text);
        const evidence = analysis.evidence.trim().replace(/\s+/g, " ");
        const grounded = evidence.length >= 12 && normalizedKnowledge.includes(evidence);
        const safe = analysis.safeToSend && grounded && !sensitive && !!draft && analysis.intent === "ENQUIRY" && analysis.sentiment !== "NEGATIVE";
        const data = {
          sentiment: analysis.sentiment, intent: analysis.intent, topic: analysis.topic.trim().toLowerCase().slice(0, 60) || null,
          suggestedReply: sensitive || !grounded ? null : draft || null, autoReplyAllowed: safe,
          requiresReview: unanswered(row) && (!safe && (analysis.intent === "ENQUIRY" || analysis.intent === "COMPLAINT" || sensitive)),
        };
        const changed = await db.socialPostComment.updateMany({ where: { id: row.id, intent: null, text: row.text }, data });
        if (changed.count) candidate.row = { ...row, ...data };
      }
    }
  } catch {
    console.warn("Comment analysis could not complete.");
  }
  const eligible = [...fresh.values()].filter(({ row, since, noReplies }) => since && row.commentedAt > since &&
    noReplies && unanswered(row) && row.autoReplyAllowed && row.suggestedReply).slice(0, 8);
  if (eligible.length && await canUseCalendarFeature(connection.calendarId, "aiAutoReplies")) {
    for (const { row, since } of eligible) {
      await sendSocialPostComment(row, connection, row.suggestedReply!, since).catch(() => undefined);
    }
  }
  return { synced, failed };
}
