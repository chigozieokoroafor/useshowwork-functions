import { db } from "@/lib/db";
import { publicCommentProviderReady, syncSocialPostComments } from "./service";
import { packageAllowsChannel } from "@/lib/engagePolicy";
import {
  canUseCalendarFeature,
  getCalendarAccess,
} from "@/lib/calendarPermissions";

// A claimed post becomes eligible again after a crash. Delivery has a separate
// per-comment reservation and never retries an ambiguous provider response.
export async function processCommentAutomation() {
  if (
    process.env.SHOWWORK_READ_ONLY === "true" ||
    process.env.SHOWWORK_SHARED_DATA_URL
  )
    return { checked: 0, failed: 0 };
  const platforms = ["INSTAGRAM", "FACEBOOK"];
  if (process.env.TIKTOK_COMMENTS_ENABLED === "true") platforms.push("TIKTOK");
  if (process.env.META_COMMENTS_ENABLED !== "true")
    return { checked: 0, failed: 0 };
  await db.$executeRaw`
 INSERT INTO "CommentPoll" ("connectionId","postId")
 SELECT c.id, posts.id FROM "SocialConnection" c
 JOIN "SocialCalendar" w ON w.id=c."calendarId"
 JOIN LATERAL (
 SELECT "platformPostId" id FROM "SocialAccountPost" WHERE "socialConnectionId"=c.id
 UNION SELECT s."platformPostId" FROM "PublishedSocialPost" s JOIN "CalendarPost" cp ON cp.id=s."calendarPostId"
 WHERE s."socialConnectionId"=c.id AND s.status='PUBLISHED' AND cp."deletedAt" IS NULL
 ) posts ON posts.id IS NOT NULL
 WHERE c.status='CONNECTED' AND c.platform::text=ANY(${platforms}::text[])
 AND (
   (
     c.platform::text='FACEBOOK'
     AND regexp_split_to_array(
       coalesce(c."tokenScopes", ''), '[,[:space:]]+'
     ) @> ARRAY[
       'pages_read_engagement',
       'pages_read_user_content',
       'pages_manage_engagement'
     ]::text[]
   )
   OR (
     c.platform::text='INSTAGRAM'
     AND (
       (
         'instagram_business_basic' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
         AND 'instagram_business_manage_comments' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
       )
       OR (
         NOT ('instagram_business_basic' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         ))
         AND 'instagram_manage_comments' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
       )
     )
   )
   OR c.platform::text='TIKTOK'
 )
 AND NOT EXISTS (SELECT FROM "CommentPoll" q WHERE q."connectionId"=c.id AND q."postId"=posts.id)
 LIMIT 500 ON CONFLICT DO NOTHING`;
  const jobs = await db.$queryRaw<{ connectionId: string; postId: string }[]>`
 WITH ready AS (
 SELECT q.* FROM "CommentPoll" q JOIN "SocialConnection" c ON c.id=q."connectionId"
 JOIN "SocialCalendar" w ON w.id=c."calendarId"
 WHERE c.status='CONNECTED' AND c.platform::text=ANY(${platforms}::text[])
 AND (
   (
     c.platform::text='FACEBOOK'
     AND regexp_split_to_array(
       coalesce(c."tokenScopes", ''), '[,[:space:]]+'
     ) @> ARRAY[
       'pages_read_engagement',
       'pages_read_user_content',
       'pages_manage_engagement'
     ]::text[]
   )
   OR (
     c.platform::text='INSTAGRAM'
     AND (
       (
         'instagram_business_basic' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
         AND 'instagram_business_manage_comments' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
       )
       OR (
         NOT ('instagram_business_basic' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         ))
         AND 'instagram_manage_comments' = ANY(
           regexp_split_to_array(coalesce(c."tokenScopes", ''), '[,[:space:]]+')
         )
       )
     )
   )
   OR c.platform::text='TIKTOK'
 )
 AND q."nextAt"<=NOW() ORDER BY q."nextAt" LIMIT 4 FOR UPDATE OF q SKIP LOCKED
 )
 UPDATE "CommentPoll" q SET "nextAt"=NOW()+interval '5 minutes'
 FROM ready r WHERE q."connectionId"=r."connectionId" AND q."postId"=r."postId"
 RETURNING q."connectionId",q."postId"`;
  const results = await Promise.allSettled(
    jobs.map(async (job) => {
      const c = await db.socialConnection.findUnique({
        where: { id: job.connectionId },
        include: { calendar: { select: { managerId: true } } },
      });
      if (
        !c ||
        !publicCommentProviderReady(c) ||
        !(await canUseCalendarFeature(c.calendarId, "socialInbox"))
      )
        return { synced: 0, failed: 1 };
      const access = await getCalendarAccess(
        c.calendar.managerId,
        c.calendarId,
      );
      if (!access || !packageAllowsChannel(access.packagePlan, c.platform))
        return { synced: 0, failed: 1 };
      return syncSocialPostComments(c, job.postId, true);
    }),
  );
  return {
    checked: results.reduce(
      (n, r) => n + (r.status === "fulfilled" ? r.value.synced : 0),
      0,
    ),
    failed: results.reduce(
      (n, r) => n + (r.status === "fulfilled" ? r.value.failed : 1),
      0,
    ),
  };
}
