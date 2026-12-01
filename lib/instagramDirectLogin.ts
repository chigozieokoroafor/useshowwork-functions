import { metaCommentScopes } from "@/lib/metaCommentScopes";
import { INSTAGRAM_LOGIN_SCOPES } from "@/lib/instagramLoginScopes";
import { appUrl } from "@/lib/url";

function config() {
  const appId = process.env.INSTAGRAM_LOGIN_APP_ID;
  const appSecret = process.env.INSTAGRAM_LOGIN_APP_SECRET;
  const origin = appUrl();
  if (!appId || !appSecret || !origin) return null;
  return { appId, appSecret, callback: `${origin}/api/calendars/instagram/login-callback` };
}

export function canPreviewInstagramLogin(actorId: string) {
  return !!config() && (process.env.INSTAGRAM_LOGIN_PREVIEW_CREATOR_IDS ?? "").split(",").some(id => id.trim() === actorId);
}

export function buildInstagramDirectLoginUrl(state: string, commentPreview = false) {
  const settings = config();
  if (!settings) throw new Error("Instagram Login is not configured.");
  const url = new URL("https://www.instagram.com/oauth/authorize");
  url.search = new URLSearchParams({
    client_id: settings.appId,
    redirect_uri: settings.callback,
    response_type: "code",
    scope: [...INSTAGRAM_LOGIN_SCOPES, ...metaCommentScopes("instagram-login", commentPreview)].join(","),
    enable_fb_login: "false",
    force_reauth: "true",
    state,
  }).toString();
  return url;
}

export class InstagramDirectLoginError extends Error {
  constructor(readonly stage: "authorization" | "token" | "profile", readonly status?: number) {
    super(`Instagram Login failed during ${stage}.`);
  }
}

async function readInstagramIdentity(response: Response) {
  return JSON.parse(await response.text(), (
    field: string,
    value: unknown,
    context?: { source?: string },
  ) => field === "user_id" && typeof value === "number" && /^\d+$/.test(context?.source ?? "")
    ? context?.source
    : value);
}

function instagramId(value: unknown): string | null {
  if (typeof value === "string" && /^\d+$/.test(value)) return value;
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

export async function exchangeInstagramDirectLogin(code: string, commentPreview = false) {
  const settings = config();
  if (!settings) throw new Error("Instagram Login is not configured.");
  const request = { cache: "no-store" as const, signal: AbortSignal.timeout(15000) };
  const short = await fetch("https://api.instagram.com/oauth/access_token", {
    ...request,
    method: "POST",
    body: new URLSearchParams({
      client_id: settings.appId,
      client_secret: settings.appSecret,
      redirect_uri: settings.callback,
      grant_type: "authorization_code",
      code,
    }),
  });
  if (!short.ok) throw new InstagramDirectLoginError("authorization", short.status);
  const received = await readInstagramIdentity(short);
  const grant = Array.isArray(received.data) && received.data.length === 1 ? received.data[0] : received;
  const { access_token: shortToken, user_id: userId, permissions } = grant;
  const granted = Array.isArray(permissions) ? permissions : typeof permissions === "string" ? permissions.split(/[\s,]+/) : [];
  const scopes = [...INSTAGRAM_LOGIN_SCOPES, ...metaCommentScopes("instagram-login", commentPreview)].filter(scope => granted.includes(scope));
  const subjectId = instagramId(userId);
  if (typeof shortToken !== "string" || !shortToken) throw new InstagramDirectLoginError("authorization");

  const exchangeUrl = new URL("https://graph.instagram.com/access_token");
  exchangeUrl.search = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: settings.appSecret, access_token: shortToken }).toString();
  const exchanged = await fetch(exchangeUrl, request);
  if (!exchanged.ok) throw new InstagramDirectLoginError("token", exchanged.status);
  const { access_token: accessToken, expires_in: expiresIn } = await exchanged.json();
  if (typeof accessToken !== "string" || !accessToken || !Number.isSafeInteger(expiresIn) || expiresIn <= 0) {
    throw new InstagramDirectLoginError("token");
  }

  const profileUrl = new URL(`https://graph.instagram.com/${process.env.META_GRAPH_API_VERSION || "v26.0"}/me`);
  profileUrl.searchParams.set("fields", "user_id,username");
  const profile = await fetch(profileUrl, { ...request, headers: { Authorization: `Bearer ${accessToken}` } });
  if (!profile.ok) throw new InstagramDirectLoginError("profile", profile.status);
  const { user_id: profileId, username } = await readInstagramIdentity(profile);
  const accountId = instagramId(profileId);
  if (!accountId || typeof username !== "string" || !username) {
    throw new InstagramDirectLoginError("profile");
  }
  return { accountId, subjectId, username, accessToken,
    // A successful authenticated profile request proves basic access.
    tokenScopes: [...new Set(["instagram_business_basic", ...scopes])].join(","),
    tokenExpiresAt: new Date(Date.now() + expiresIn * 1000) };
}
