import { knowledgeVersion, normalizedReply } from "./context";
import type { SocialPostComment, SocialConnection } from "@prisma/client";
import { db } from "@/lib/db";
import {
  hasCalendarPermission,
  canUseCalendarFeature,
} from "@/lib/calendarPermissions";
import { commentAI } from "./policy";
import {
  effective,
  decision,
  classify,
  due,
  type Configuration,
} from "./automation";
export async function reserve(
  c: SocialConnection,
  row: SocialPostComment,
  revision: number,
  published: number,
) {
  const { calendarId } = c;
  const policy = await db.commentPolicy.findUnique({ where: { calendarId } });
  if (
    !policy ||
    policy.revision !== revision ||
    !commentAI(c.platform) ||
    !(await hasCalendarPermission(
      policy.actor,
      calendarId,
      "publishing.manage",
    )) ||
    !(await hasCalendarPermission(policy.actor, calendarId, "inbox.reply")) ||
    !(await canUseCalendarFeature(calendarId, "aiAutoReplies")) ||
    !(await canUseCalendarFeature(calendarId, "socialInbox"))
  )
    return false;
  const { profile, active } = effective(
    policy.config as unknown as Configuration,
    c.id,
    row.platformPostId,
    published,
    +policy.changedAt,
  );
  const { kind } = classify(row.text, row.intent, row.sentiment, row.topic);
  if (
    !active ||
    row.commentedAt <= policy.changedAt ||
    decision(profile, kind, true) !== "Reply" ||
    !due(profile, +row.commentedAt, new Date()) ||
    !row.suggestedReply ||
    row.suggestedReply.length > profile.length
  )
    return false;
  const currentVersion = await knowledgeVersion(calendarId);
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<
      { revision: number }[]
    >`SELECT revision FROM "CommentPolicy" WHERE "calendarId"=${calendarId} FOR UPDATE`;
    if (locked[0]?.revision !== revision) return false;
    const fresh = await tx.socialPostComment.findFirst({
      where: {
        id: row.id,
        sendState: "SENDING",
        assignedTo: null,
        hidden: false,
        resolvedAt: null,
        requiresReview: false,
        autoReplyAllowed: true,
        knowledgeVersion: row.knowledgeVersion,
        text: row.text,
        suggestedReply: row.suggestedReply,
        connection: {
          calendarId,
          status: "CONNECTED",
          platformAccountId: c.platformAccountId,
        },
      },
    });
    if (!fresh) return false;
    const connectionId = c.id;
    const prior = await tx.commentActivity.findMany({
      where: {
        connectionId,
        action: "Attempt",
        createdAt: { gte: new Date(Date.now() - 86400000) },
      },
      select: { response: true },
    });
    if (
      row.knowledgeVersion !== currentVersion ||
      prior.some(
        (a) =>
          a.response &&
          normalizedReply(a.response) === normalizedReply(row.suggestedReply!),
      )
    ) {
      await tx.socialPostComment.update({
        where: { id: row.id },
        data: { autoReplyAllowed: false, requiresReview: true },
      });
      await tx.commentActivity.create({
        data: {
          commentId: row.id,
          connectionId,
          revision,
          action: "Review",
          reason:
            row.knowledgeVersion !== currentVersion
              ? "Business Knowledge changed after drafting"
              : "Repeated reply within 24 hours",
          response: row.suggestedReply,
          input: row.text,
        },
      });
      return false;
    }
    if (prior.length >= profile.limit) return false;
    await tx.commentActivity.create({
      data: {
        connectionId,
        commentId: row.id,
        action: "Attempt",
        response: row.suggestedReply,
        input: row.text,
        reason: kind,
        revision,
      },
    });
    return true;
  });
}
