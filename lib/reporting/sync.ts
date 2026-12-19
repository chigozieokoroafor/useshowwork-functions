import { refreshWindowMs } from "../channelRefresh";
import { syncSocialPostComments } from "@/lib/socialComments/service";
import { refreshInstagramLoginConnection } from "@/lib/instagramLoginConnection";
import { usesInstagramLogin } from "@/lib/instagramLoginScopes";
import { Prisma, type SocialConnection } from "@prisma/client";
import { canAccessCalendarById } from "@/lib/calendarPermissions";
import { SYNC_REPORTING_PLATFORMS } from "./capabilities";
import { db } from "@/lib/db";
import { getSocialReportingAdapter } from "@/lib/reporting/adapters";
import { utcSnapshotDate } from "@/lib/socialReporting";
import type { NormalizedSocialMetrics } from "@/lib/reporting/types";

function snapshotFields(metrics: NormalizedSocialMetrics) {
  return {
    reach: metrics.reach ?? null,
    impressions: metrics.impressions ?? null,
    views: metrics.views ?? null,
    engagement: metrics.engagement ?? null,
    engagementRate: metrics.engagementRate ?? null,
    likes: metrics.likes ?? null,
    comments: metrics.comments ?? null,
    shares: metrics.shares ?? null,
    saves: metrics.saves ?? null,
    clicks: metrics.clicks ?? null,
    additionalMetrics: metrics.additionalMetrics
      ? metrics.additionalMetrics as Prisma.InputJsonValue
      : Prisma.JsonNull,
  };
}

function accountSnapshotFields(metrics: NormalizedSocialMetrics, followerGrowth: number | null) {
  return {
    followers: metrics.followers ?? null,
    followerGrowth,
    reach: metrics.reach ?? null,
    impressions: metrics.impressions ?? null,
    views: metrics.views ?? null,
    engagement: metrics.engagement ?? null,
    additionalMetrics: metrics.additionalMetrics
      ? metrics.additionalMetrics as Prisma.InputJsonValue
      : Prisma.JsonNull,
  };
}

// Analytics permissions, rate limits and temporary refresh failures do
// not establish that publishing or messaging credentials were revoked.
function needsReauthorization(connection: SocialConnection, error: unknown) {
  if (!connection.accessToken) return true;
  if (error instanceof Error && "metaCode" in error && error.metaCode === 190) return true;
  const expired = (connection.accessTokenExpiresAt?.getTime() ?? Infinity) <= Date.now();
  const renewable = connection.refreshToken && (!connection.refreshTokenExpiresAt || connection.refreshTokenExpiresAt.getTime() > Date.now());
  return expired && !renewable;
}

async function syncConnection(initialConnection: SocialConnection & {
  publishedPosts: { id: string; platformPostId: string | null; providerReference: string | null; publishedAt: Date | null }[];
}) {
  const adapter = getSocialReportingAdapter(initialConnection.platform);
  if (!adapter) {
    await db.socialConnection.update({
      where: { id: initialConnection.id },
      data: {
        lastSyncAttemptAt: new Date(),
        lastSyncError: `${initialConnection.platform} reporting adapter is not available yet.`,
      },
    });
    return { connectionId: initialConnection.id, status: "UNSUPPORTED" as const };
  }

  await db.socialConnection.update({
    where: { id: initialConnection.id },
    data: { lastSyncAttemptAt: new Date(), lastSyncError: null },
  });

  let connection: SocialConnection = initialConnection;
  try {
    const expiring = connection.accessTokenExpiresAt && connection.accessTokenExpiresAt.getTime() <= Date.now() + refreshWindowMs(connection.platform);
    if (usesInstagramLogin(connection)) connection = await refreshInstagramLoginConnection(connection);
    else if (expiring && adapter.refreshConnection) connection = await adapter.refreshConnection(connection);
    else if (expiring) throw new Error(`${connection.platform} connection has expired. Reconnect the account to continue reporting.`);

    // Account-level analytics and the native platform feed are the source
    // of truth. A stale Showwork-linked post must not cancel that sync.
    const accountMetrics = await adapter.fetchAccountMetrics(connection);
    let postMetrics = new Map<string, NormalizedSocialMetrics>();
    let postMetricsError: string | null = null;
    try {
      postMetrics = await adapter.fetchPostMetrics(connection, initialConnection.publishedPosts);
    } catch (error) {
      postMetricsError = error instanceof Error ? error.message : "Showwork post metrics could not be refreshed.";
      console.warn(`Showwork post metric sync failed for ${connection.platform} connection ${connection.id}:`, error);
    }
    const snapshotDate = accountMetrics.snapshotDate ?? utcSnapshotDate();
    const previousAccountSnapshot = await db.socialAccountMetricSnapshot.findFirst({
      where: { socialConnectionId: connection.id, snapshotDate: { lt: snapshotDate } },
      orderBy: { snapshotDate: "desc" },
      select: { followers: true },
    });
    const followerGrowth = accountMetrics.followers != null && previousAccountSnapshot?.followers != null
      ? accountMetrics.followers - previousAccountSnapshot.followers
      : null;

    if (connection.platform === "TIKTOK") {
      // Older syncs stored each video's lifetime counters as if they were
      // daily account metrics. Clear those misleading aggregates; the current
      // video counters are now persisted against their native platform posts.
      await db.socialAccountMetricSnapshot.updateMany({
        where: { socialConnectionId: connection.id },
        data: { reach: null, impressions: null, views: null, engagement: null, additionalMetrics: Prisma.JsonNull },
      });
    }

    // Some platforms (including Instagram) return account-wide daily
    // insights as a time series. Persist each returned day so reporting
    // includes content published outside Showwork as well as linked posts.
    for (const daily of accountMetrics.dailySnapshots ?? []) {
      const fields = {
        reach: daily.reach ?? null,
        impressions: daily.impressions ?? null,
        views: daily.views ?? null,
        engagement: daily.engagement ?? null,
        additionalMetrics: daily.additionalMetrics
          ? daily.additionalMetrics as Prisma.InputJsonValue
          : Prisma.JsonNull,
      };
      await db.socialAccountMetricSnapshot.upsert({
        where: {
          socialConnectionId_snapshotDate: {
            socialConnectionId: connection.id,
            snapshotDate: daily.snapshotDate,
          },
        },
        create: {
          socialConnectionId: connection.id,
          snapshotDate: daily.snapshotDate,
          followers: null,
          followerGrowth: null,
          ...fields,
        },
        update: fields,
      });
    }

    const nativePosts = accountMetrics.accountPosts ?? [];
    for (let offset = 0; offset < nativePosts.length; offset += 25) {
      const batch = nativePosts.slice(offset, offset + 25);
      await db.$transaction(batch.map((post) => db.socialAccountPost.upsert({
        where: {
          socialConnectionId_platformPostId: {
            socialConnectionId: connection.id,
            platformPostId: post.platformPostId,
          },
        },
        create: {
          socialConnectionId: connection.id,
          ...post,
          metricsUpdatedAt: new Date(),
        },
        update: {
          ...post,
          metricsUpdatedAt: new Date(),
        },
      })));
    }

    await db.socialAccountMetricSnapshot.upsert({
      where: { socialConnectionId_snapshotDate: { socialConnectionId: connection.id, snapshotDate } },
      create: {
        socialConnectionId: connection.id,
        snapshotDate,
        ...accountSnapshotFields(accountMetrics, followerGrowth),
      },
      update: accountSnapshotFields(accountMetrics, followerGrowth),
    });

    for (const post of initialConnection.publishedPosts) {
      const metrics = postMetrics.get(post.id);
      if (!metrics) continue;
      await db.socialPostMetricSnapshot.upsert({
        where: { publishedSocialPostId_snapshotDate: { publishedSocialPostId: post.id, snapshotDate } },
        create: {
          publishedSocialPostId: post.id,
          snapshotDate,
          engagementRateBasis: metrics.engagementRateBasis ?? null,
          ...snapshotFields(metrics),
        },
        update: {
          engagementRateBasis: metrics.engagementRateBasis ?? null,
          ...snapshotFields(metrics),
        },
      });
    }

    await db.socialConnection.updateMany({
      where: { id: connection.id, status: "CONNECTED", connectedAt: connection.connectedAt, accessToken: connection.accessToken },
      data: {
        status: "CONNECTED",
        lastSyncAt: new Date(),
        lastSyncError: [
          ...(accountMetrics.reportingWarnings ?? []),
          ...(postMetricsError ? [postMetricsError] : []),
        ].join("; ").slice(0, 2000) || null,
      },
    });
    if (process.env.META_COMMENTS_ENABLED === "true" && (["INSTAGRAM", "FACEBOOK"].includes(connection.platform) || connection.platform === "TIKTOK" && process.env.TIKTOK_COMMENTS_ENABLED === "true")) {
      await syncSocialPostComments(connection).catch(() => console.warn("Social comments sync deferred."));
    }
    return { connectionId: connection.id, status: "SYNCED" as const, postsUpdated: postMetrics.size };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Social reporting sync failed.";
    const reauth = needsReauthorization(connection, error);
    const updated = await db.socialConnection.updateMany({
      where: { id: connection.id, status: "CONNECTED", connectedAt: connection.connectedAt, accessToken: connection.accessToken },
      data: {
        ...(reauth ? { status: "NEEDS_REAUTH" as const } : {}),
        lastSyncError: message.slice(0, 2000),
      },
    });
    const tokenRejected = error instanceof Error && "tokenRejected" in error && error.tokenRejected === true;
    if ((reauth || tokenRejected) && updated.count) {
      const { recordWorkspaceNotice } = await import("@/lib/workspaceNotifications");
      await recordWorkspaceNotice({
        calendarId: connection.calendarId, kind: "channel", actor: "Showwork",
        key: `${connection.id}:reauth:${connection.connectedAt?.toISOString()}`,
        title: reauth ? `Reconnect ${connection.platform} in Channels` : "TikTok analytics access interrupted",
        description: reauth ? "Access has expired or was revoked. Reconnect to resume syncing."
          : "TikTok rejected analytics access. We’ll retry automatically. If this continues, reconnect in Channels.",
      });
    }
    console.error(`Reporting sync failed for ${initialConnection.platform} connection ${initialConnection.id}:`, error);
    return { connectionId: initialConnection.id, status: "FAILED" as const, error: message };
  }
}

/** Sync each account independently so one provider failure never blocks others. */
async function syncConnections(calendarId?: string) {
  const connections = await db.socialConnection.findMany({
    where: { platform: { in: [...SYNC_REPORTING_PLATFORMS] }, status: { in: ["CONNECTED", "NEEDS_REAUTH"] }, ...(calendarId ? { calendarId } : {}) },
    include: {
      publishedPosts: {
        where: { status: "PUBLISHED" },
        select: { id: true, platformPostId: true, providerReference: true, publishedAt: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });
  const results = [];
  for (const connection of connections) {
    if (connection.status === "NEEDS_REAUTH") {
      results.push({ connectionId: connection.id, status: "NEEDS_REAUTH" as const });
      continue;
    }
    if (await canAccessCalendarById(connection.calendarId)) results.push(await syncConnection(connection));
  }
  return { total: connections.length, results };
}

export async function syncConnectedSocialReporting() {
  return syncConnections();
}

export async function syncCalendarSocialReporting(calendarId: string) {
  return syncConnections(calendarId);
}

/** Queue entrypoint rechecks access and connection state immediately before provider IO. */
export async function syncReportingConnection(connectionId: string) {
  const connection = await db.socialConnection.findUnique({
    where: { id: connectionId },
    include: { publishedPosts: { where: { status: "PUBLISHED" },
      select: { id: true, platformPostId: true, providerReference: true, publishedAt: true },
      orderBy: { publishedAt: "desc" }, take: 100 } },
  });
  if (!connection || connection.status !== "CONNECTED" || !getSocialReportingAdapter(connection.platform) || !(await canAccessCalendarById(connection.calendarId))) {
    return { status: "SKIPPED" as const };
  }
  return syncConnection(connection);
}
