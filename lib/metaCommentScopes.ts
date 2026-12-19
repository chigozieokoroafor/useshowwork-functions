import { canPreviewMetaComments } from "./metaCommentPolicy";
export * from "./metaCommentPolicy";

export async function canPreviewWorkspaceComments(calendarId: string, actorId?: string): Promise<boolean> {
  if (process.env.META_COMMENTS_ENABLED !== "true" || (actorId !== undefined && !canPreviewMetaComments(actorId))) return false;
  const { db } = await import("@/lib/db");
  const calendar = await db.socialCalendar.findUnique({ where: { id: calendarId }, select: { managerId: true } });
  return canPreviewMetaComments(calendar?.managerId);
}
