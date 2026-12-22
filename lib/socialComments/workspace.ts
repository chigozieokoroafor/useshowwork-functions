import { commentVersion } from "./events";
import { defaults, type Configuration } from "./automation";
import { previewReceipt } from "./manualPreview";
import { commentDetails } from "./details";
import { effectiveTeamPermissions } from "@/lib/calendarTeamPolicy";
import { db } from "@/lib/db";
import {
  canUseCalendarFeature,
  getCalendarAccess,
  hasCalendarPermission,
} from "@/lib/calendarPermissions";
import { canPreviewMetaComments } from "@/lib/metaCommentScopes";
import { packageAllowsChannel } from "@/lib/engagePolicy";
import { publicCommentProviderReady } from "./service";
import { commentAI } from "./policy";
import { publicUrlFor } from "@/lib/r2";
import type { SocialPlatform } from "@prisma/client";

export async function platformsFor(actor: string, calendarId: string) {
  const access = await getCalendarAccess(actor, calendarId);
  const supported: SocialPlatform[] = ["INSTAGRAM", "FACEBOOK"];
  if (process.env.TIKTOK_COMMENTS_ENABLED === "true") supported.push("TIKTOK");
  return access
    ? supported.filter((p) => packageAllowsChannel(access.packagePlan, p))
    : [];
}
export async function responders(calendarId: string) {
  const [calendar, members] = await Promise.all([
    db.socialCalendar.findUniqueOrThrow({
      where: { id: calendarId },
      select: { manager: { select: { id: true, name: true } } },
    }),
    db.calendarCollaborator.findMany({
      where: { calendarId },
      select: {
        role: true,
        permissions: true,
        customPermissions: true,
        creator: { select: { id: true, name: true } },
      },
    }),
  ]);
  const list = [
    calendar.manager,
    ...members
      .filter((m) =>
        effectiveTeamPermissions(
          m.role,
          m.permissions,
          m.customPermissions,
        ).includes("inbox.reply"),
      )
      .map((m) => m.creator),
  ].filter((m) => canPreviewMetaComments(m.id));
  return list.map((m) => ({ id: m.id, name: m.name || "Team member" }));
}
type Reply = {
  id: string;
  text: string;
  author: string | null;
  authorId?: string;
  at: string;
  owner?: boolean;
  avatar?: string;
};
export async function commentWorkspace(
  actor: string,
  calendarId: string,
  manage: boolean,
  query: URLSearchParams,
) {
  const legacy =
    process.env.NODE_ENV === "development" &&
    !!process.env.SHOWWORK_SHARED_DATA_URL;
  const supported = await platformsFor(actor, calendarId);
  const platform = query.get("platform");
  const scope = {
    calendarId,
    status: "CONNECTED" as const,
    platform: {
      in: supported.filter((p) => !platform || platform.split(",").includes(p)),
    },
  };
  const [
    connections,
    team,
    canReply,
    canManage,
    canSync,
    leadView,
    leadWrite,
    leadPlan,
    auto,
    analyze,
  ] = await Promise.all([
    db.socialConnection.findMany({ where: scope }),
    responders(calendarId),
    hasCalendarPermission(actor, calendarId, "inbox.reply"),
    hasCalendarPermission(actor, calendarId, "publishing.manage"),
    hasCalendarPermission(actor, calendarId, "analytics.manage"),
    legacy ? false : hasCalendarPermission(actor, calendarId, "leads.view"),
    legacy ? false : hasCalendarPermission(actor, calendarId, "leads.manage"),
    legacy ? false : canUseCalendarFeature(calendarId, "leadManagement"),
    canUseCalendarFeature(calendarId, "aiAutoReplies"),
    legacy
      ? false
      : canUseCalendarFeature(calendarId, "performanceRecommendations"),
  ]);
  const channels = connections.map((c) => ({
    id: c.id,
    name: c.username || c.accountName || c.platform,
    platform: c.platform,
    available: publicCommentProviderReady(c),
    synced: c.commentsSyncedAt ?? null,
    syncFailedAt: c.commentSyncFailedAt ?? null,
    previewFailures: 0,
    previewCount: 0,
    mediaChecked: 0,
    ai: commentAI(c.platform),
  }));
  const policy = legacy
    ? null
    : await db.commentPolicy.findUnique({ where: { calendarId } });
  const config = policy
    ? (policy.config as unknown as Configuration)
    : defaults();
  const activity =
    legacy || !manage
      ? []
      : await db.commentActivity.findMany({
          where: {
            connectionId: { in: channels.map((c) => c.id) },
            comment: { connection: { calendarId } },
          },
          select: {
            input: true,
            response: true,
            commentId: true,
            connectionId: true,
            action: true,
            reason: true,
            revision: true,
            createdAt: true,
            id: true,
          },
          orderBy: { createdAt: "desc" },
          take: 200,
        });
  const owner =
    manage && canManage
      ? await db.socialCalendar.findUnique({
          where: { id: calendarId },
          select: { managerId: true },
        })
      : null;
  const usage = owner
    ? await db.contentWorkspaceUsage.findUnique({
        where: { creatorId: owner.managerId },
        select: { aiGenerationsUsed: true },
      })
    : null;
  let truncated = false;
  const from = query.get("from"),
    to = query.get("to");
  const posts = (
    await Promise.all(
      connections.map(async (c) => {
        const link = { socialConnectionId: c.id };
        const comments = await db.socialPostComment.findMany({
          where: {
            ...link,
            commentedAt: {
              ...(from ? { gte: new Date(from) } : {}),
              ...(to ? { lt: new Date(to) } : {}),
            },
          },
          orderBy: { commentedAt: "desc" },
          take: 1001,
          include: {
            notes:
              manage && !legacy ? { orderBy: { createdAt: "asc" } } : false,
            lead:
              manage && !legacy && leadView && leadPlan
                ? {
                    select: {
                      id: true,
                      name: true,
                      status: true,
                      calendarId: true,
                    },
                  }
                : false,
          },
        });
        const activeIds = [
          ...new Set(comments.slice(0, 1000).map((r) => r.platformPostId)),
        ];
        const preview = legacy && canSync && publicCommentProviderReady(c);
        const fetchPosts = (extra?: string[]) =>
          Promise.all([
            db.publishedSocialPost.findMany({
              where: {
                ...link,
                calendarId,
                status: "PUBLISHED",
                platformPostId: extra
                  ? { in: extra }
                  : manage || preview
                    ? { not: null }
                    : { in: activeIds },
                calendarPost: { deletedAt: null },
              },
              orderBy: { publishedAt: "desc" },
              take: extra ? extra.length : manage || preview ? 61 : 1000,
              select: {
                platformPostId: true,
                publishedAt: true,
                permalink: true,
                calendarPost: {
                  select: {
                    id: true,
                    caption: true,
                    commentAutoReplySince: true,
                    assets: {
                      orderBy: { displayOrder: "asc" },
                      take: 1,
                      select: {
                        mediaType: true,
                        fileKey: true,
                        posterFileKey: true,
                      },
                    },
                  },
                },
              },
            }),
            db.socialAccountPost.findMany({
              where: {
                ...link,
                ...(extra || (!manage && !preview)
                  ? { platformPostId: { in: extra ?? activeIds } }
                  : {}),
              },
              select: {
                id: true,
                platformPostId: true,
                caption: true,
                publishedAt: true,
                permalink: true,
                commentAutoReplySince: true,
                commentThumbnail: !legacy,
                likes: true,
                reach: true,
                shares: true,
                views: true,
                saves: true,
              },
              orderBy: { publishedAt: "desc" },
              take: extra ? extra.length : manage || preview ? 61 : 1000,
            }),
          ]);
        const [published, imported] = await fetchPosts();
        if (
          comments.length > 1000 ||
          (manage && (published.length > 60 || imported.length > 60))
        )
          truncated = true;
        const ids = new Set([
          ...published
            .slice(0, manage ? 60 : 1000)
            .map((p) => p.platformPostId!),
          ...imported.slice(0, manage ? 60 : 1000).map((p) => p.platformPostId),
        ]);
        // A webhook can reference an older post outside the recent-post picker.
        const missing = manage ? activeIds.filter((id) => !ids.has(id)) : [];
        if (missing.length) {
          const [older, external] = await fetchPosts(missing);
          published.push(...older);
          imported.push(...external);
          for (const post of [...older, ...external])
            if (post.platformPostId) ids.add(post.platformPostId);
        }
        const channel = channels.find((x) => x.id === c.id)!;
        const grouped = new Map<string, typeof comments>();
        for (const comment of comments.slice(0, 1000)) {
          const list = grouped.get(comment.platformPostId) ?? [];
          list.push(comment);
          grouped.set(comment.platformPostId, list);
          if (!ids.has(comment.platformPostId)) truncated = true;
        }
        if (preview) {
          const { previewThreads, mergePreview, previewMedia } =
            await import("./preview");
          const manual =
            query.get("refresh") === "1" &&
            (!query.has("refreshConnection") ||
              query.get("refreshConnection") === c.id);
          let candidates: Set<string> | undefined;
          if (c.platform === "INSTAGRAM") {
            try {
              const list = previewMedia(c, manual);
              const media = await list.media;
              channel.mediaChecked = media.length;
              candidates = new Set();
              for (const item of media) {
                const id = item.platformPostId;
                ids.add(id);
                const existing = imported.find((x) => x.platformPostId === id);
                if (existing) Object.assign(existing, item);
                else
                  imported.push({
                    ...item,
                    id: "preview:" + id,
                    commentAutoReplySince: null,
                    reach: null,
                    saves: null,
                    views: null,
                    shares: null,
                  });
                if (item.comments !== 0) candidates.add(id);
                else grouped.delete(id);
              }
              if (!candidates.size) channel.synced = new Date(list.time);
            } catch {
              channel.previewFailures++;
            }
          }
          const requested = query.get("refreshPost");
          const recent = [
            ...new Set(
              [...published, ...imported]
                .sort(
                  (a, b) =>
                    (b.publishedAt?.getTime() ?? 0) -
                    (a.publishedAt?.getTime() ?? 0),
                )
                .flatMap((x) =>
                  x.platformPostId && ids.has(x.platformPostId)
                    ? [x.platformPostId]
                    : [],
                ),
            ),
          ];
          const targets =
            requested &&
            query.get("refreshConnection") === c.id &&
            ids.has(requested)
              ? [
                  requested,
                  ...recent.filter(
                    (id) =>
                      id !== requested && (!candidates || candidates.has(id)),
                  ),
                ]
              : recent.filter((id) => !candidates || candidates.has(id));
          const { pages, failed } = await previewThreads(c, targets, manual);
          channel.previewFailures += failed;
          channel.previewCount = pages.size;
          for (const [id, { page, time }] of pages) {
            grouped.set(
              id,
              mergePreview(c, id, page, grouped.get(id) ?? [], from, to),
            );
            if (!channel.synced || channel.synced.getTime() < time)
              channel.synced = new Date(time);
            if (!page.complete) truncated = true;
          }
        }
        return [...ids].map((id) => {
          const publishedPost = published.find((p) => p.platformPostId === id),
            source = publishedPost?.calendarPost,
            external = imported.find((p) => p.platformPostId === id);
          const asset = source?.assets[0],
            key =
              asset?.mediaType === "PHOTO"
                ? asset.fileKey
                : asset?.posterFileKey;
          return {
            id: c.id + ":" + id,
            channel,
            platformPostId: id,
            settingId: source?.id ?? external!.id,
            imported: !source,
            autoReply: source
              ? !!source.commentAutoReplySince
              : !!external?.commentAutoReplySince,
            caption: source?.caption ?? external?.caption ?? "",
            date: publishedPost?.publishedAt ?? external?.publishedAt ?? null,
            url: publishedPost?.permalink ?? external?.permalink ?? null,
            thumbnail:
              key && process.env.R2_PUBLIC_URL
                ? publicUrlFor(key)
                : (external?.commentThumbnail ?? null),
            metrics: {
              reach: external?.reach ?? null,
              views: external?.views ?? null,
              likes: external?.likes ?? null,
              shares: external?.shares ?? null,
              saves: external?.saves ?? null,
            },
            comments: (grouped.get(id) ?? []).map((row) => {
              const replies = (
                Array.isArray(row.replies) ? row.replies : []
              ) as Reply[];
              const receipt = legacy
                ? previewReceipt(c.id, row.providerCommentId)
                : undefined;
              const sent = row.sentReply as
                (Reply & { followUps?: Reply[] }) | null;
              const confirmed: Reply[] = [
                ...(sent ? [sent, ...(sent.followUps ?? [])] : []),
                ...(receipt?.replies ?? []),
              ];
              const state = receipt
                ? receipt.failed
                  ? "FAILED"
                  : receipt.reply
                    ? "SENT"
                    : "UNKNOWN"
                : row.sendState;
              const thread = [
                ...new Map(
                  [...confirmed, ...replies].map((r) => [r.id, r]),
                ).values(),
              ]
                .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
                .map((r) => ({
                  id: r.id,
                  text: r.text,
                  author: r.author,
                  at: r.at,
                  owner: !!(
                    confirmed.some((item) => item.id === r.id) ||
                    r.owner ||
                    (r.authorId &&
                      (r.authorId === c.platformAccountId ||
                        r.authorId === c.instagramLoginSubjectId)) ||
                    (c.platform === "INSTAGRAM" &&
                      r.author &&
                      r.author.toLowerCase() === c.username?.toLowerCase())
                  ),
                }));
              const first = thread
                .filter(
                  (r) =>
                    r.owner && Date.parse(r.at) >= row.commentedAt.getTime(),
                )
                .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
              return {
                id: row.id,
                previewTarget:
                  legacy &&
                  manage &&
                  canReply &&
                  canSync &&
                  preview &&
                  c.platform !== "TIKTOK" &&
                  !row.hidden &&
                  !row.resolvedAt &&
                  (state === "NONE" || state === "SENT" || state === "FAILED")
                    ? row.providerCommentId
                    : null,
                text: row.text,
                author: manage ? row.author : null,
                avatar: manage ? row.avatar : null,
                at: row.commentedAt,
                url: row.originalUrl,
                replies: manage ? thread : [],
                answeredAt: first?.at ?? null,
                replyBy: row.replyBy,
                automatic: row.automatic,
                teamReplyAt: confirmed[0]?.at ?? null,
                requiresReview: row.requiresReview,
                state,
                status: row.resolvedAt
                  ? "Resolved"
                  : state === "FAILED" && !first
                    ? "Unanswered"
                    : first || state === "SENT"
                      ? "Replied"
                      : state !== "NONE"
                        ? "Unconfirmed"
                        : "Unanswered",
                ...commentDetails(row),
                topic: row.topic,
                converted:
                  !legacy && leadView && leadPlan ? !!row.leadId : null,
                assignedTo: manage ? row.assignedTo : null,
                hidden: row.hidden,
                liked: row.liked,
                notes: manage && !legacy ? row.notes : [],
                lead:
                  manage &&
                  leadView &&
                  leadPlan &&
                  row.lead?.calendarId === calendarId
                    ? {
                        id: row.lead.id,
                        name: row.lead.name,
                        status: row.lead.status,
                      }
                    : null,
                suggestion:
                  !legacy && manage && canReply && channel.ai
                    ? row.suggestedReply
                    : null,
              };
            }),
          };
        });
      }),
    )
  )
    .flat()
    .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
  return {
    version:
      manage && !legacy && !platform
        ? commentVersion(connections, policy?.revision ?? 0)
        : null,
    config: manage ? config : defaults(),
    revision: policy?.revision ?? 0,
    changedAt: policy?.changedAt ?? null,
    activity,
    actor,
    usage: usage?.aiGenerationsUsed ?? null,
    channels,
    posts,
    team,
    truncated,

    readOnly: legacy,
    canReply: !legacy && manage && canReply,
    canManage: !legacy && manage && canManage,
    canSync: manage && canSync,
    canLead: !legacy && manage && leadPlan && leadWrite,
    auto: !legacy && auto,
    analyze: !legacy && analyze && canSync,
  };
}
