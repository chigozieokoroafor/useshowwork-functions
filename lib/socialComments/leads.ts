import { db } from "@/lib/db";
export async function linkCommentLead(
  calendarId: string,
  id: string,
  actor: string,
  revision?: number,
) {
  return db.$transaction(async (tx) => {
    if (revision) {
      const [current] = await tx.$queryRaw<
        { revision: number }[]
      >`SELECT revision FROM "CommentPolicy" WHERE "calendarId"=${calendarId} FOR UPDATE`;
      if (current?.revision !== revision) return null;
    }
    await tx.$queryRaw`SELECT id FROM "SocialPostComment" WHERE id=${id} FOR UPDATE`;
    const row = await tx.socialPostComment.findFirst({
      where: { id, connection: { calendarId, status: "CONNECTED" } },
      include: {
        contact: true,
        connection: { select: { platform: true, username: true } },
      },
    });
    if (!row || row.leadId) return row?.leadId;
    if (
      revision &&
      (!row.contact ||
        row.requiresReview ||
        row.assignedTo ||
        row.resolvedAt ||
        row.sendState !== "NONE" ||
        row.hidden)
    )
      return null;
    let leadId: string | null = null;
    if (row.contact) {
      const identity = row.contact.identity;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${identity},0))`;
      leadId =
        (
          await tx.socialPostComment.findFirst({
            where: {
              contact: { identity },
              lead: { calendarId },
              connection: { calendarId },
            },
            select: { leadId: true },
          })
        )?.leadId ?? null;
    }
    if (!leadId) {
      const lead = await tx.calendarLead.create({
        data: {
          calendarId,
          name: row.author?.slice(0, 120) || "Social enquiry",
          source: "SOCIAL",
          notes: [
            row.connection.platform,
            row.connection.username,
            "Post " + row.platformPostId,
            "Comment " + row.providerCommentId,
          ]
            .filter(Boolean)
            .join(" · "),
          temperature: row.intent === "PURCHASE_INTENT" ? "HOT" : "WARM",
        },
      });
      leadId = lead.id;
    }
    await tx.socialPostComment.update({ where: { id }, data: { leadId } });
    await tx.commentActivity.create({
      data: {
        commentId: id,
        connectionId: row.socialConnectionId,
        actor,
        revision: revision ?? 0,
        action: "Lead",
        input: row.text,
        reason: "Linked to workspace lead",
      },
    });
    return leadId;
  });
}
