import { normalizeTeamRole } from "@/lib/calendarTeamPolicy";
import { TEAM_ACKNOWLEDGEMENT } from "./handoffConsent";
import type { Prisma, SocialPlatform } from "@prisma/client";
import { db } from "@/lib/db";
import { businessResponseStage, workflowPlatforms } from "./responsePolicy";
import { handoffRecipientIds } from "./handoffRecipients";

export function hasConversationWorkflow(platform: SocialPlatform) {
  return workflowPlatforms.some(candidate => candidate === platform);
}

export async function unansweredMessages(tx: Prisma.TransactionClient, conversationId: string, newest = false) {
  const lastReply = await tx.socialLeadMessage.findFirst({
    where: { conversationId, direction: "OUTBOUND", text: { not: TEAM_ACKNOWLEDGEMENT }, status: { in: ["SENT", "DELIVERED", "READ"] } },
    orderBy: { platformCreatedAt: "desc" },
    select: { platformCreatedAt: true },
  });
  return tx.socialLeadMessage.findMany({
    where: { conversationId, direction: "INBOUND", ...(lastReply ? { platformCreatedAt: { gt: lastReply.platformCreatedAt } } : {}) },
    orderBy: [{ platformCreatedAt: newest ? "desc" : "asc" }, { id: "asc" }],
    select: { id: true, platformCreatedAt: true },
    take: 1,
  });
}

export async function queueResponseAlert(tx: Prisma.TransactionClient, conversationId: string, stage: number) {
  const thread = await tx.socialLeadConversation.findUniqueOrThrow({
    where: { id: conversationId },
    select: { assignedCreatorId: true, responseVersion: true, calendar: { select: { managerId: true, collaborators: { select: { creatorId: true, role: true, permissions: true, customPermissions: true } } } } },
  });
  const team = handoffRecipientIds(thread.calendar.managerId, thread.calendar.collaborators);
  const managers = thread.calendar.collaborators.filter(member => normalizeTeamRole(member.role) === "MANAGER" && team.includes(member.creatorId));
  const recipients = stage >= 2 ? (managers.length ? managers.map(member => member.creatorId) : [thread.calendar.managerId])
    : thread.assignedCreatorId && team.includes(thread.assignedCreatorId) ? [thread.assignedCreatorId] : team;
  await tx.inboxHandoffNotification.createMany({
    data: recipients.map(recipientId => ({ conversationId, eventVersion: thread.responseVersion, recipientId, responseStage: stage })),
    skipDuplicates: true,
  });
}

export async function startTeamWait(tx: Prisma.TransactionClient, conversationId: string, since: Date, notify = true) {
  const changed = await tx.socialLeadConversation.updateMany({
    where: { id: conversationId, resolvedAt: null, waitingSince: null },
    data: { waitingSince: since, responseStage: 0, responseVersion: { increment: 1 } },
  });
  if (!changed.count) {
    await tx.socialLeadConversation.updateMany({
      where: { id: conversationId, resolvedAt: null, waitingSince: { gt: since } },
      data: { waitingSince: since },
    });
    return;
  }
  await tx.socialLeadConversation.updateMany({
    where: { id: conversationId, aiPausedAt: null },
    data: { aiPausedAt: new Date(), aiHandoffReason: "Waiting for a teammate to reply.", aiControlVersion: { increment: 1 } },
  });
  if (notify) await queueResponseAlert(tx, conversationId, 0);
}

export async function processInboxResponseDeadlines(now = new Date()) {
  let cursor: string | undefined;
  for (;;) {
    const threads = await db.socialLeadConversation.findMany({
      where: { waitingSince: { lte: now }, resolvedAt: null, responseStage: { lt: 3 }, platform: { in: [...workflowPlatforms] }, connection: { status: { in: ["CONNECTED", "NEEDS_REAUTH"] } } },
      select: { id: true, waitingSince: true, responseStage: true, calendar: { select: { inboxSettings: { select: { responsePolicy: true } } } } },
      orderBy: { id: "asc" }, take: 100, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const thread of threads) {
      const stage = businessResponseStage(thread.waitingSince!, now, thread.calendar.inboxSettings?.responsePolicy);
      if (stage <= thread.responseStage) continue;
      await db.$transaction(async tx => {
        const changed = await tx.socialLeadConversation.updateMany({
          where: { id: thread.id, waitingSince: thread.waitingSince, resolvedAt: null, responseStage: thread.responseStage },
          data: { responseStage: stage },
        });
        if (changed.count) await queueResponseAlert(tx, thread.id, stage);
      });
    }
    if (threads.length < 100) return;
    cursor = threads.at(-1)!.id;
  }
}
