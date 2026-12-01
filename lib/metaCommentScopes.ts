import { hasInstagramScope, usesInstagramLogin } from "@/lib/instagramLoginScopes";

export function canPreviewMetaComments(creatorId?: string | null): boolean {
  return process.env.META_COMMENTS_ENABLED === "true" && !!creatorId &&
    (process.env.INSTAGRAM_LOGIN_PREVIEW_CREATOR_IDS ?? "").split(",").some(id => id.trim() === creatorId);
}

export async function canPreviewWorkspaceComments(calendarId: string, actorId?: string): Promise<boolean> {
  if (process.env.META_COMMENTS_ENABLED !== "true" || (actorId !== undefined && !canPreviewMetaComments(actorId))) return false;
  const { db } = await import("@/lib/db");
  const calendar = await db.socialCalendar.findUnique({ where: { id: calendarId }, select: { managerId: true } });
  return canPreviewMetaComments(calendar?.managerId);
}

export function metaCommentScopes(channel: "facebook" | "instagram" | "instagram-login", preview = false): string[] {
  if (!preview) return [];
  if (channel === "facebook") return ["pages_read_user_content", "pages_manage_engagement"];
  return [channel === "instagram-login" ? "instagram_business_manage_comments" : "instagram_manage_comments"];
}

export function hasMetaCommentAccess(connection: { platform: string; tokenScopes?: string | null }) {
  if (connection.platform === "FACEBOOK") {
    return ["pages_read_engagement", "pages_read_user_content", "pages_manage_engagement"].every(scope => hasInstagramScope(connection.tokenScopes, scope));
  }
  return connection.platform === "INSTAGRAM" && hasInstagramScope(connection.tokenScopes,
    usesInstagramLogin(connection) ? "instagram_business_manage_comments" : "instagram_manage_comments");
}
