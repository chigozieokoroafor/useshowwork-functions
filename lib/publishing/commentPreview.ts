import { canPreviewMetaComments } from "../metaCommentPolicy";
import type { OwnershipDatabase } from "./ownership";

export async function canPreviewWorkspaceComments(
  database: OwnershipDatabase,
  calendarId: string,
  actorId: string,
) {
  if (!canPreviewMetaComments(actorId)) return false;
  return database.transaction(async (tx) => {
    const result = await tx.query(
      'SELECT "managerId" FROM "SocialCalendar" WHERE id=$1',
      [calendarId],
    );
    return canPreviewMetaComments(result.rows[0]?.managerId);
  });
}
