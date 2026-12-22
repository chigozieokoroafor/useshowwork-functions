import { ReplyRejected } from "./status";
import { knowledgeVersion, conversation, relevant, supported } from "./context";
import {
  classify,
  decision,
  effective,
  due,
  type Configuration,
} from "./automation";
import { commentAI, postOrder } from "./policy";
import {
  hasTikTokCommentAccess,
  readTikTokCommentThreads,
  hasTikTokCommentReplies,
  replyToTikTokComment,
} from "./tiktok";
import { canPreviewWorkspaceComments } from "@/lib/metaCommentScopes";
import type { SocialConnection, SocialPostComment } from "@prisma/client";
import { db } from "@/lib/db";
import { canUseCalendarFeature } from "@/lib/calendarPermissions";
import { consumeCalendarAiGeneration } from "@/lib/contentWorkspaceUsage";
import { getBusinessKnowledgeContext } from "@/lib/knowledge/context";
import { analyzePublicPostComments, verifyCommentAnswers } from "@/lib/openai";
import {
  isSensitiveMessage,
  maskSensitiveText,
} from "@/lib/socialMessaging/safety";
import { requiredHandoffReason } from "@/lib/socialMessaging/handoff";
import {
  commentProviderReady,
  hasMetaCommentReplies,
  readMetaCommentThreads,
  replyToMetaComment,
} from "./meta";

function unanswered(comment: SocialPostComment) {
  return (
    Array.isArray(comment.replies) &&
    !comment.replies.length &&
    comment.sendState === "NONE"
  );
}

export function publicCommentProviderReady(connection: SocialConnection) {
  return connection.platform === "TIKTOK"
    ? connection.status === "CONNECTED" &&
        !!connection.tikTokMessagingAccessToken &&
        hasTikTokCommentAccess(connection)
    : commentProviderReady(connection);
}

export async function sendSocialPostComment(
  comment: SocialPostComment,
  connection: SocialConnection,
  text: string,
  autoSince?: Date,
  actorId?: string,
  policyVersion?: { revision: number; published: number },
) {
  if (!publicCommentProviderReady(connection))
    throw new Error("Reconnect this channel and grant comment access.");
  if (!(await canPreviewWorkspaceComments(connection.calendarId)))
    throw new Error("Comment preview is unavailable.");
  if (isSensitiveMessage(text))
    throw new Error("Remove sensitive details before sending a public reply.");
  const followUp =
    !autoSince &&
    !!actorId &&
    (comment.sendState === "SENT" ||
      (comment.sendState === "FAILED" && !!comment.sentReply));
  type Sent = { id: string; text: string; at: string; author: string | null };
  const first = comment.sentReply as (Sent & { followUps?: Sent[] }) | null;
  if (
    followUp &&
    (!first ||
      [first, ...(first.followUps ?? [])].some(
        (r) => r.text.trim() === text.trim(),
      ))
  )
    throw Error("Check your previous replies before sending the same message.");
  const previousState =
    !autoSince && actorId && comment.sendState === "FAILED"
      ? "FAILED"
      : followUp
        ? "SENT"
        : "NONE";
  // A lost provider acknowledgment must not cause a second public reply.
  const claimed = await db.socialPostComment.updateMany({
    where: {
      id: comment.id,
      resolvedAt: null,
      hidden: false,
      sendState: previousState,
      ...(followUp && first ? { sentReply: { equals: first } } : {}),
      text: comment.text,
      ...(autoSince
        ? {
            assignedTo: null,
            requiresReview: false,
            replies: { equals: [] },
            autoReplyAllowed: true,
            suggestedReply: text,
          }
        : {}),
    },
    data: { sendState: "SENDING" },
  });
  if (!claimed.count)
    throw new Error(
      "A reply is already tracked. Check the post before trying again.",
    );

  let current: SocialConnection;
  try {
    current = await db.socialConnection.findUniqueOrThrow({
      where: { id: connection.id },
    });
    if (
      current.accessToken !== connection.accessToken ||
      current.status !== "CONNECTED" ||
      current.tikTokMessagingBusinessId !== connection.tikTokMessagingBusinessId
    ) {
      await db.socialPostComment.update({
        where: { id: comment.id },
        data: { sendState: previousState },
      });
      throw new Error("Connection changed. Refresh the comments.");
    }
    if (autoSince) {
      const alreadyAnswered =
        current.platform === "TIKTOK"
          ? await hasTikTokCommentReplies(
              current,
              comment.platformPostId,
              comment.providerCommentId,
            )
          : await hasMetaCommentReplies(current, comment.providerCommentId);
      const published = await db.publishedSocialPost.findFirst({
        where: {
          socialConnectionId: current.id,
          platformPostId: comment.platformPostId,
          status: "PUBLISHED",
          calendarPost: { deletedAt: null },
        },
        select: { calendarPost: { select: { commentAutoReplySince: true } } },
      });
      const enabled = published
        ? published.calendarPost.commentAutoReplySince
        : (
            await db.socialAccountPost.findFirst({
              where: {
                socialConnectionId: current.id,
                platformPostId: comment.platformPostId,
              },
              select: { commentAutoReplySince: true },
            })
          )?.commentAutoReplySince;
      const permitted =
        !alreadyAnswered &&
        (policyVersion
          ? await (
              await import("./dispatch")
            ).reserve(
              current,
              comment,
              policyVersion.revision,
              policyVersion.published,
            )
          : enabled?.getTime() === autoSince.getTime() &&
            !(await db.commentPolicy.findUnique({
              where: { calendarId: current.calendarId },
            })));
      if (!permitted) {
        await db.socialPostComment.update({
          where: { id: comment.id },
          data: { sendState: "NONE" },
        });
        return;
      }
    }
  } catch (error) {
    await db.socialPostComment.updateMany({
      where: { id: comment.id, sendState: "SENDING" },
      data: { sendState: previousState },
    });
    throw error;
  }

  try {
    const reply =
      connection.platform === "TIKTOK"
        ? await replyToTikTokComment(
            current,
            comment.platformPostId,
            comment.providerCommentId,
            text,
          )
        : await replyToMetaComment(connection, comment.providerCommentId, text);
    await db.socialPostComment.update({
      where: { id: comment.id },
      data: {
        sendState: "SENT",
        automatic: followUp ? comment.automatic : !!autoSince,
        replyBy: followUp ? comment.replyBy : (actorId ?? null),
        sentReply:
          followUp && first
            ? { ...first, followUps: [...(first.followUps ?? []), reply] }
            : reply,
        requiresReview: false,
      },
    });
    return true;
  } catch (error) {
    const rejected = error instanceof ReplyRejected;
    await db.socialPostComment.updateMany({
      where: { id: comment.id, sendState: "SENDING" },
      data: {
        sendState: rejected ? "FAILED" : "UNKNOWN",
        requiresReview: true,
      },
    });
    if (rejected) throw error;
    throw new Error(
      "The channel did not confirm delivery. Check the post for the reply before sending another.",
    );
  }
}

export async function syncSocialPostComments(
  connection: SocialConnection,
  onlyPostId?: string,
  recovery = false,
) {
  if (
    !publicCommentProviderReady(connection) ||
    !(await canPreviewWorkspaceComments(connection.calendarId))
  )
    return { synced: 0, failed: 0 };
  if (connection.platform === "TIKTOK") {
    const { freshTikTokBusinessConnection } =
      await import("@/lib/socialMessaging/tiktok");
    try {
      connection = await freshTikTokBusinessConnection(connection);
    } catch {
      return { synced: 0, failed: 1 };
    }
    if (!publicCommentProviderReady(connection))
      return { synced: 0, failed: 1 };
  }
  const [published, imported] = await Promise.all([
    db.publishedSocialPost.findMany({
      where: {
        socialConnectionId: connection.id,
        status: "PUBLISHED",
        platformPostId: onlyPostId ?? { not: null },
        calendarPost: { deletedAt: null },
      },
      select: {
        publishedAt: true,
        platformPostId: true,
        calendarPost: {
          select: {
            caption: true,
            contentIdea: true,
            category: true,
            commentAutoReplySince: true,
          },
        },
      },
      orderBy: { publishedAt: "desc" },
      take: 8,
    }),
    db.socialAccountPost.findMany({
      where: {
        socialConnectionId: connection.id,
        ...(onlyPostId ? { platformPostId: onlyPostId } : {}),
      },
      select: {
        caption: true,
        publishedAt: true,
        platformPostId: true,
        commentAutoReplySince: true,
      },
      orderBy: { publishedAt: "desc" },
      take: 8,
    }),
  ]);
  const policy = await db.commentPolicy.findUnique({
    where: { calendarId: connection.calendarId },
  });
  const config = policy?.config as unknown as Configuration | undefined;
  const context = (id: string) => {
    const publishedAt =
      published.find((p) => p.platformPostId === id)?.publishedAt ??
      imported.find((p) => p.platformPostId === id)?.publishedAt;
    const date = publishedAt?.getTime() ?? 0;
    return {
      date,
      rule:
        config && policy
          ? effective(config, connection.id, id, date, +policy.changedAt)
          : undefined,
    };
  };
  const postIds = postOrder(published, imported);
  let synced = 0;
  let failed = 0;
  const fresh = new Map<
    string,
    { row: SocialPostComment; since?: Date; noReplies: boolean }
  >();
  for (const platformPostId of postIds) {
    try {
      const { threads, complete } =
        connection.platform === "TIKTOK"
          ? await readTikTokCommentThreads(connection, platformPostId)
          : await readMetaCommentThreads(connection, platformPostId);
      const linked = published.find(
        (post) => post.platformPostId === platformPostId,
      );
      const since = policy
        ? context(platformPostId).rule?.active
          ? policy.changedAt
          : undefined
        : ((linked
            ? linked.calendarPost.commentAutoReplySince
            : imported.find((post) => post.platformPostId === platformPostId)
                ?.commentAutoReplySince) ?? undefined);
      for (const thread of threads) {
        if (
          thread.authorId === connection.platformAccountId ||
          (thread.authorId &&
            thread.authorId === connection.instagramLoginSubjectId) ||
          (connection.platform === "INSTAGRAM" &&
            thread.author &&
            thread.author.toLowerCase() === connection.username?.toLowerCase())
        )
          continue;
        const key = {
          socialConnectionId: connection.id,
          platformPostId,
          providerCommentId: thread.id,
        };
        const data = {
          avatar: thread.avatar,
          ...("originalUrl" in thread
            ? {
                originalUrl: thread.originalUrl,
                hidden: thread.hidden ?? undefined,
                liked: thread.liked ?? undefined,
              }
            : {}),
          author: thread.author,
          text: thread.text,
          replies: thread.replies,
          commentedAt: new Date(thread.at),
        };
        await db.socialPostComment.updateMany({
          where: { ...key, text: { not: data.text }, sendState: "NONE" },
          data: {
            ...data,
            intent: null,
            sentiment: null,
            topic: null,
            suggestedReply: null,
            autoReplyAllowed: false,
            requiresReview: false,
          },
        });
        const row = await db.socialPostComment.upsert({
          where: { socialConnectionId_platformPostId_providerCommentId: key },
          create: { ...key, ...data },
          update: data,
        });
        if (thread.authorId) {
          const identity = JSON.stringify([
            connection.calendarId,
            connection.platform,
            connection.platformAccountId,
            thread.authorId,
          ]);
          await db.commentContact.upsert({
            where: { commentId: row.id },
            create: { commentId: row.id, identity },
            update: { identity },
          });
        }
        fresh.set(row.id, { row, since, noReplies: !thread.replies.length });
      }
      if (complete)
        await db.socialPostComment.deleteMany({
          where: {
            socialConnectionId: connection.id,
            platformPostId,
            providerCommentId: { notIn: threads.map((thread) => thread.id) },
            sendState: "NONE",
          },
        });
      synced++;
    } catch (error) {
      console.warn("Social post comment sync failed", {
        platform: connection.platform,
        connectionId: connection.id,
        platformPostId,
        reason:
          error instanceof Error
            ? error.message.slice(0, 250)
            : "Unknown error",
      });
      failed++;
    }
  }

  if (synced || failed)
    await db.socialConnection.updateMany({
      where: {
        id: connection.id,
        status: "CONNECTED",
        platformAccountId: connection.platformAccountId,
      },
      data: failed
        ? { commentSyncFailedAt: new Date() }
        : { commentsSyncedAt: new Date(), commentSyncFailedAt: null },
    });
  // Recovery always imports permitted comments. It cannot opt a workspace
  // into analysis or revive a legacy posting rule.
  if (
    recovery &&
    (!policy || config?.paused || !commentAI(connection.platform))
  )
    return { synced, failed };

  const caption = (id: string) => {
    const post = published.find((p) => p.platformPostId === id)?.calendarPost;
    return maskSensitiveText(
      [
        post?.caption ?? imported.find((p) => p.platformPostId === id)?.caption,
        post?.category,
        post?.contentIdea,
      ]
        .filter(Boolean)
        .join(" · "),
    ).slice(0, 800);
  };
  const reasons = new Map<string, string>();
  const candidates = [...fresh.values()]
    .filter(
      ({ row }) =>
        unanswered(row) &&
        !row.resolvedAt &&
        !row.intent &&
        !row.assignedTo &&
        !row.requiresReview &&
        row.text.trim() &&
        !row.hidden &&
        !isSensitiveMessage(row.text) &&
        !requiredHandoffReason(row.text) &&
        classify(row.text).kind !== "Sensitive",
    )
    .filter(
      ({ row }) =>
        !config?.paused &&
        (!policy ||
          (row.commentedAt > policy.changedAt &&
            !context(row.platformPostId).rule?.excluded)),
    )
    .slice(0, 12);
  if (candidates.length && commentAI(connection.platform))
    try {
      const quota = await consumeCalendarAiGeneration(connection.calendarId);
      if (quota.allowed) {
        const comments = await Promise.all(
          candidates.map(async ({ row }, i) => ({
            id: String(i),
            post: caption(row.platformPostId),
            text: maskSensitiveText(row.text).slice(0, 700),
            history: await conversation(row),
          })),
        );
        const version = await knowledgeVersion(connection.calendarId);
        const knowledge = await getBusinessKnowledgeContext(
          connection.calendarId,
          comments
            .map((c) =>
              [c.text, c.post, ...c.history.map((h) => h.customer)].join(" "),
            )
            .join("\n"),
          "reply",
        );
        const recent = await db.commentActivity.findMany({
          where: {
            connectionId: connection.id,
            action: "Sent",
            response: { not: null },
          },
          select: { response: true },
          orderBy: { createdAt: "desc" },
          take: 8,
        });
        const analyses = await analyzePublicPostComments({
          knowledge,
          voice: {
            tone: await commentVoice(connection.calendarId),
            recentReplies: recent.map((a) => a.response),
            preferences: candidates.map(({ row }, i) => {
              const p = context(row.platformPostId).rule?.profile;
              return {
                id: String(i),
                language: p?.language,
                emoji: p?.emoji,
                maxCharacters: p?.length,
              };
            }),
          },
          comments,
        });
        const drafts = analyses.flatMap((a) => {
          const comment = comments.find((c) => c.id === a.id);
          return comment &&
            a.safeToSend &&
            a.reply.trim() &&
            !isSensitiveMessage(a.reply) &&
            relevant(comment.text, a.evidence, a.reply) &&
            supported(
              knowledge,
              a.evidence.trim().replace(/\s+/g, " "),
              a.reply,
            )
            ? [
                {
                  id: a.id,
                  question: comment.text,
                  post: comment.post,
                  reply: a.reply,
                  evidence: a.evidence,
                },
              ]
            : [];
        });
        const verified = drafts.length
          ? await verifyCommentAnswers({ knowledge, drafts })
          : new Set<string>();
        for (const [index, candidate] of candidates.entries()) {
          const { row } = candidate;
          const analysis = analyses.find((item) => item.id === String(index));
          if (
            !analysis ||
            analyses.filter((a) => a.id === analysis.id).length !== 1
          )
            continue;
          const draft =
            analysis.reply.length <= 1000 ? analysis.reply.trim() : "";
          const sensitive =
            isSensitiveMessage(row.text) ||
            isSensitiveMessage(draft) ||
            !!requiredHandoffReason(row.text);
          const evidence = analysis.evidence.trim().replace(/\s+/g, " ");
          const grounded =
            supported(knowledge, evidence, draft) &&
            (!analysis.safeToSend || verified.has(analysis.id));
          if (!grounded || !draft)
            reasons.set(row.id, "No reliable answer in Business Knowledge");
          else if (!analysis.safeToSend)
            reasons.set(row.id, "AI flagged uncertainty or risk");
          const rule = context(row.platformPostId).rule;
          const kind = classify(
            row.text,
            analysis.intent,
            analysis.sentiment,
            analysis.topic,
          ).kind;
          const safe =
            analysis.safeToSend &&
            verified.has(analysis.id) &&
            grounded &&
            !sensitive &&
            !/https?:|www\./i.test(draft) &&
            !!draft &&
            (rule
              ? decision(rule.profile, kind, true) === "Reply" &&
                draft.length <= rule.profile.length &&
                (rule.profile.emoji ||
                  !/\p{Extended_Pictographic}/u.test(draft)) &&
                !/sent (you )?(a )?(dm|message)|check your (inbox|dm)/i.test(
                  draft,
                )
              : analysis.intent === "ENQUIRY") &&
            analysis.sentiment !== "NEGATIVE";
          const data = {
            knowledgeVersion: version,
            sentiment: analysis.sentiment,
            intent: analysis.intent,
            topic: analysis.topic.trim().toLowerCase().slice(0, 60) || null,
            suggestedReply:
              sensitive || !grounded || !analysis.safeToSend
                ? null
                : draft || null,
            autoReplyAllowed: safe,
            requiresReview:
              !policy &&
              unanswered(row) &&
              !safe &&
              (analysis.intent === "ENQUIRY" ||
                analysis.intent === "COMPLAINT" ||
                sensitive),
          };
          const changed = await db.socialPostComment.updateMany({
            where: {
              id: row.id,
              intent: null,
              text: row.text,
              assignedTo: null,
              requiresReview: false,
              sendState: "NONE",
              resolvedAt: null,
            },
            data,
          });
          if (changed.count) candidate.row = { ...row, ...data };
          else fresh.delete(row.id);
        }
      }
    } catch {
      console.warn("Comment analysis could not complete.");
    }
  if (policy && !config?.paused) {
    for (const { row, noReplies } of fresh.values()) {
      if (
        !noReplies ||
        row.hidden ||
        row.resolvedAt ||
        row.assignedTo ||
        !unanswered(row) ||
        row.commentedAt <= policy.changedAt
      )
        continue;
      const rule = context(row.platformPostId).rule!;
      if (rule.excluded) continue;
      const kind = classify(
        row.text,
        row.intent,
        row.sentiment,
        row.topic,
      ).kind;
      let action = decision(
        rule.profile,
        kind,
        !!row.suggestedReply && commentAI(connection.platform),
      );
      const sensitive =
        isSensitiveMessage(row.text) ||
        requiredHandoffReason(row.text) ||
        kind === "Sensitive";
      if (
        !row.intent &&
        !sensitive &&
        commentAI(connection.platform) &&
        !candidates.some((c) => c.row.id === row.id)
      )
        continue;
      if (
        sensitive ||
        (["Complaint", "Negative feedback"].includes(kind) &&
          !["Flag", "Assign"].includes(action))
      )
        action = "Review";
      if (
        rule.profile.mode === "Manual" &&
        ["Assign", "Create lead"].includes(action)
      )
        action = "Review";
      if (action === "Ignore" || action === "Suggest") {
        if (candidates.some((c) => c.row.id === row.id) && row.intent)
          await db.commentActivity.create({
            data: {
              commentId: row.id,
              connectionId: connection.id,
              action,
              reason: kind + " · " + rule.profile.mode + " mode",
              input: maskSensitiveText(row.text),
              response: row.suggestedReply,
              revision: policy.revision,
            },
          });
        continue;
      }
      if (action === "Create lead") {
        if (row.leadId) continue;
        if (
          rule.active &&
          !row.requiresReview &&
          !isSensitiveMessage(row.text) &&
          !requiredHandoffReason(row.text) &&
          (await (
            await import("@/lib/calendarPermissions")
          ).hasCalendarPermission(
            policy.actor,
            connection.calendarId,
            "leads.manage",
          )) &&
          (await canUseCalendarFeature(connection.calendarId, "leadManagement"))
        ) {
          const created = await (
            await import("./leads")
          ).linkCommentLead(
            connection.calendarId,
            row.id,
            policy.actor,
            policy.revision,
          );
          if (created) continue;
        }
        action = "Review";
      }
      if (action === "Reply" && !row.autoReplyAllowed) action = "Review";
      if (!["Review", "Flag", "Assign"].includes(action)) continue;
      const member = action === "Assign" && rule.profile.assignee;
      const assignedTo =
        member &&
        (await (
          await import("@/lib/calendarPermissions")
        ).hasCalendarPermission(member, connection.calendarId, "inbox.reply"))
          ? member
          : null;
      const changed = await db.socialPostComment.updateMany({
        where: {
          id: row.id,
          assignedTo: null,
          sendState: "NONE",
          resolvedAt: null,
          ...(!assignedTo ? { requiresReview: false } : {}),
        },
        data: { requiresReview: true, assignedTo, autoReplyAllowed: false },
      });
      if (changed.count) {
        await db.workspaceNotification.upsert({
          where: {
            calendarId_eventKey: {
              calendarId: connection.calendarId,
              eventKey: "comment-review-" + row.id,
            },
          },
          create: {
            calendarId: connection.calendarId,
            eventKey: "comment-review-" + row.id,
            kind: "COMMENT_REVIEW",
            title: "Comment needs review",
            description: kind + " · Open Comments to review.",
          },
          update: {},
        });
      }
      if (changed.count)
        await db.commentActivity.create({
          data: {
            commentId: row.id,
            connectionId: connection.id,
            action,
            input: sensitive
              ? "[Sensitive comment]"
              : maskSensitiveText(row.text),
            response: sensitive ? null : row.suggestedReply,
            reason:
              kind +
              " · " +
              (sensitive
                ? "Human assistance required"
                : !commentAI(connection.platform)
                  ? "AI processing disabled"
                  : !row.intent
                    ? "Analysis or AI allowance unavailable"
                    : (reasons.get(row.id) ??
                      "Review required by safety checks or configured rules")),
            revision: policy.revision,
          },
        });
    }
  }
  const eligible = [...fresh.values()]
    .filter(
      ({ row, since, noReplies }) =>
        commentAI(connection.platform) &&
        !row.resolvedAt &&
        !row.hidden &&
        since &&
        row.commentedAt > since &&
        noReplies &&
        unanswered(row) &&
        row.autoReplyAllowed &&
        row.suggestedReply,
    )
    .slice(0, 8);
  if (
    eligible.length &&
    (await canUseCalendarFeature(connection.calendarId, "aiAutoReplies"))
  ) {
    for (const { row, since } of eligible) {
      const { date, rule } = context(row.platformPostId);
      if (
        rule &&
        (!rule.active || !due(rule.profile, +row.commentedAt, new Date()))
      )
        continue;
      const outcome = await sendSocialPostComment(
        row,
        connection,
        row.suggestedReply!,
        since,
        undefined,
        policy ? { revision: policy.revision, published: date } : undefined,
      ).catch(() => false);
      if (policy && outcome !== undefined)
        await db.commentActivity.create({
          data: {
            commentId: row.id,
            connectionId: connection.id,
            input: maskSensitiveText(row.text),
            response: row.suggestedReply,
            action: outcome ? "Sent" : "Check delivery",
            reason: outcome
              ? "Provider confirmed"
              : "Check the original before retrying",
            revision: policy.revision,
          },
        });
    }
  }
  return { synced, failed };
}

async function commentVoice(calendarId: string) {
  const settings = await db.socialInboxSettings.findUnique({
    where: { calendarId },
    select: { aiReplyProfile: true },
  });
  const profile = settings?.aiReplyProfile;
  return profile &&
    typeof profile === "object" &&
    !Array.isArray(profile) &&
    typeof profile.tone === "string"
    ? profile.tone.slice(0, 60)
    : undefined;
}
export async function suggestPublicReply(
  comment: Pick<SocialPostComment, "text" | "platformPostId">,
  connection: SocialConnection,
) {
  if (
    !commentAI(connection.platform) ||
    isSensitiveMessage(comment.text) ||
    requiredHandoffReason(comment.text)
  )
    throw Error("Review this comment personally.");
  const calendarId = connection.calendarId;
  if (!(await consumeCalendarAiGeneration(calendarId)).allowed)
    throw Error("AI allowance exhausted.");
  const text = maskSensitiveText(comment.text).slice(0, 700);
  const key = {
    socialConnectionId: connection.id,
    platformPostId: comment.platformPostId,
  };
  const imported = await db.socialAccountPost.findFirst({
    where: key,
    select: { caption: true },
  });
  const post = maskSensitiveText(
    imported?.caption ??
      (
        await db.publishedSocialPost.findFirst({
          where: { ...key, calendarId, status: "PUBLISHED" },
          select: { calendarPost: { select: { caption: true } } },
        })
      )?.calendarPost.caption ??
      "",
  ).slice(0, 350);
  const knowledge = await getBusinessKnowledgeContext(
    calendarId,
    text + " " + post,
    "reply",
  );
  const result = await analyzePublicPostComments({
    knowledge,
    voice: await commentVoice(calendarId),
    comments: [{ id: "1", text, post }],
  });
  const draft = result.find((r) => r.id === "1");
  const evidence = draft?.evidence?.trim().replace(/\s+/g, " ");
  if (
    !draft?.reply?.trim() ||
    !evidence ||
    evidence.length < 12 ||
    !supported(knowledge, evidence, draft.reply) ||
    isSensitiveMessage(draft.reply)
  )
    throw Error("No supported answer.");
  return draft.reply.trim().slice(0, 1000);
}
