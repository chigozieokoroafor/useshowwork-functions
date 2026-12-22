import type { SocialConnection } from "@prisma/client";
import { db } from "@/lib/db";
import { freshTikTokConnection } from "@/lib/tiktokConnection";
import type { NormalizedSocialMetrics, PublishedPostRef, SocialAccountPostRecord, SocialReportingAdapter } from "@/lib/reporting/types";

const API_BASE = "https://open.tiktokapis.com/v2";
const REPORTING_HISTORY_DAYS = 366;
const MAX_VIDEO_LIST_PAGES = 10;
type TikTokUserStats = {
  follower_count?: number;
  following_count?: number;
  likes_count?: number;
  video_count?: number;
};

async function apiGet<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error?.code !== "ok") {
    const code = data.error?.code;
    if (code === "scope_not_authorized") throw new Error("TikTok reporting permission is missing. Reconnect TikTok and grant profile statistics and video access.");
    if (response.status === 401 || code === "access_token_invalid" || code === "access_token_expired") throw Object.assign(new Error("TikTok access expired. Reconnect TikTok to renew analytics access."), { tokenRejected: true });
    if (response.status === 429 || code === "rate_limit_exceeded") throw new Error("TikTok analytics rate limit reached. Try syncing again later.");
    throw new Error(`TikTok reporting request failed (${response.status}). Try syncing again later.`);
  }
  if (!data.data || typeof data.data !== "object") throw new Error("TikTok returned an incomplete analytics response. Try syncing again.");
  return data.data as T;
}

async function apiPost<T>(path: string, token: string, body: unknown): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error?.code !== "ok") {
    const code = data.error?.code;
    if (code === "scope_not_authorized") throw new Error("TikTok reporting permission is missing. Reconnect TikTok and grant profile statistics and video access.");
    if (response.status === 401 || code === "access_token_invalid" || code === "access_token_expired") throw Object.assign(new Error("TikTok access expired. Reconnect TikTok to renew analytics access."), { tokenRejected: true });
    if (response.status === 429 || code === "rate_limit_exceeded") throw new Error("TikTok analytics rate limit reached. Try syncing again later.");
    throw new Error(`TikTok reporting request failed (${response.status}). Try syncing again later.`);
  }
  if (!data.data || typeof data.data !== "object") throw new Error("TikTok returned an incomplete analytics response. Try syncing again.");
  return data.data as T;
}

function hasScope(connection: SocialConnection, scope: string): boolean {
  return (connection.tokenScopes ?? "").split(/[\s,]+/).includes(scope);
}

export const tiktokReportingAdapter: SocialReportingAdapter = {
  platform: "TIKTOK",

  async refreshConnection(connection) {
    return freshTikTokConnection(connection);
  },

  async fetchAccountMetrics(connection): Promise<NormalizedSocialMetrics> {
    const canReadStats = hasScope(connection, "user.info.stats");
    const canReadVideos = hasScope(connection, "video.list");
    const missing = [!canReadStats && "user.info.stats", !canReadVideos && "video.list"].filter(Boolean);
    const reportingWarnings = missing.length
      ? [`TikTok analytics unavailable for permissions not granted: ${missing.join(", ")}. Reconnect TikTok from Channel access and grant profile statistics and video access. You do not need to disconnect first.`]
      : [];
    if (!connection.accessToken) throw new Error("TikTok connection needs to be renewed.");
    const [result, videos] = await Promise.all([
      canReadStats
        ? apiGet<{ user?: TikTokUserStats }>(
            "/user/info/?fields=follower_count,following_count,likes_count,video_count", connection.accessToken,
          )
        : Promise.resolve<{ user?: TikTokUserStats }>({}),
      canReadVideos ? listReportingVideos(connection.accessToken) : Promise.resolve([]),
    ]);
    const user = result.user ?? {};
    return {
      reportingWarnings: [...reportingWarnings, ...(videos.length >= MAX_VIDEO_LIST_PAGES * 20 ? ["TikTok analytics covers up to 200 recent public videos from the last 366 days; older videos may be excluded."] : [])],
      followers: typeof user.follower_count === "number" ? user.follower_count : null,
      // TikTok returns current lifetime counters per video, not a historical
      // daily account time series. The report aggregates these on native posts.
      views: null,
      engagement: null,
      accountPosts: videos.flatMap((video): SocialAccountPostRecord[] => {
        if (typeof video.create_time !== "number") return [];
        const likes = video.like_count ?? null;
        const comments = video.comment_count ?? null;
        const shares = video.share_count ?? null;
        return [{
          platformPostId: video.id,
          caption: video.video_description || video.title || null,
          postType: "VIDEO",commentThumbnail:video.cover_image_url??null,
          publishedAt: new Date(video.create_time * 1000),
          permalink: video.share_url ?? null,
          views: video.view_count ?? null,
          likes,
          comments,
          shares,
          engagement: likes !== null && comments !== null && shares !== null ? likes + comments + shares : null,
        }];
      }),
      additionalMetrics: {
        ...(typeof user.following_count === "number" ? { followingCount: user.following_count } : {}),
        ...(typeof user.likes_count === "number" ? { totalLikes: user.likes_count } : {}),
        ...(typeof user.video_count === "number" ? { videoCount: user.video_count } : {}),
        ...(canReadVideos ? { reportedVideos: videos.length } : {}),
      },
    };
  },

  async fetchPostMetrics(connection: SocialConnection, posts: PublishedPostRef[]) {
    if (!hasScope(connection, "video.list")) return new Map<string, NormalizedSocialMetrics>();
    if (!connection.accessToken) throw new Error("TikTok connection needs to be renewed.");
    const postsWithIds = posts.filter((post) => !!post.platformPostId);
    const results = new Map<string, NormalizedSocialMetrics>();
    for (let offset = 0; offset < postsWithIds.length; offset += 20) {
      const batch = postsWithIds.slice(offset, offset + 20);
      const result = await apiPost<{ videos?: {
        id: string;
        create_time?: number;
        view_count?: number;
        like_count?: number;
        comment_count?: number;
        share_count?: number;
        title?: string;
        cover_image_url?:string;video_description?: string;
      }[] }>(
        "/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count,title,video_description",
        connection.accessToken,
        { filters: { video_ids: batch.map((post) => post.platformPostId) } },
      );
      const byPlatformId = new Map((result.videos ?? []).map((video) => [video.id, video]));
      for (const post of batch) {
        const video = byPlatformId.get(post.platformPostId!);
        if (!video) continue;
        const views = typeof video.view_count === "number" ? video.view_count : null;
        const likes = typeof video.like_count === "number" ? video.like_count : null;
        const comments = typeof video.comment_count === "number" ? video.comment_count : null;
        const shares = typeof video.share_count === "number" ? video.share_count : null;
        const engagement = likes !== null && comments !== null && shares !== null
          ? likes + comments + shares
          : null;
        results.set(post.id, {
          views,
          likes,
          comments,
          shares,
          engagement,
          engagementRate: engagement !== null && views ? engagement / views : null,
          engagementRateBasis: engagement !== null && views ? "views" : null,
          additionalMetrics: {
            ...(video.title ? { title: video.title } : {}),
            ...(video.video_description ? { description: video.video_description } : {}),
          },
          sourceUpdatedAt: typeof video.create_time === "number" ? new Date(video.create_time * 1000) : null,
        });
      }
    }
    return results;
  },
};

async function listReportingVideos(token: string) {
  const oldestIncluded = Math.floor(Date.now() / 1000) - REPORTING_HISTORY_DAYS * 24 * 60 * 60;
  const videos: {
    id: string;
    create_time?: number;
    title?: string;
    cover_image_url?:string;video_description?: string;
    share_url?: string;
    view_count?: number;
    like_count?: number;
    comment_count?: number;
    share_count?: number;
  }[] = [];
  let cursor: number | undefined;

  for (let page = 0; page < MAX_VIDEO_LIST_PAGES; page++) {
    const result = await apiPost<{
      videos?: typeof videos;
      cursor?: number;
      has_more?: boolean;
    }>(
      "/video/list/?fields=id,create_time,title,video_description,share_url,cover_image_url,view_count,like_count,comment_count,share_count",
      token,
      { max_count: 20, ...(cursor ? { cursor } : {}) },
    );
    const pageVideos = result.videos ?? [];
    videos.push(...pageVideos.filter(video => typeof video.create_time !== "number" || video.create_time >= oldestIncluded));
    const oldestOnPage = pageVideos.reduce<number | null>((oldest, video) =>
      typeof video.create_time === "number" ? Math.min(oldest ?? video.create_time, video.create_time) : oldest, null);
    if (!result.has_more || !result.cursor || (oldestOnPage !== null && oldestOnPage < oldestIncluded)) break;
    cursor = result.cursor;
  }
  return videos;
}
