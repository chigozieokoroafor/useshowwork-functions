import { effectiveTeamPermissions, normalizeTeamRole } from "@/lib/calendarTeamPolicy";

type Member = { creatorId: string; role: string; permissions: string[]; customPermissions: boolean };
export function handoffRecipientIds(ownerId: string, members: Member[]): string[] {
  const responsible = members.filter(member => effectiveTeamPermissions(member.role, member.permissions, member.customPermissions).includes("inbox.reply"));
  const recipients = responsible.length ? responsible : members.filter(member => normalizeTeamRole(member.role) === "SOCIAL_MEDIA_MANAGER");
  return [...new Set([ownerId, ...recipients.map(member => member.creatorId)])];
}

