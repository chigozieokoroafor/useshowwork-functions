import { createHmac, timingSafeEqual } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { instagramLoginScopeMarker } from "@/lib/instagramLoginScopes";
import { canAccessCalendarById } from "@/lib/calendarPermissions";
import { syncSocialPostComments } from "@/lib/socialComments/service";
import { hasMetaCommentAccess } from "@/lib/metaCommentScopes";
import { db } from "@/lib/db";
import { getFacebookMessengerProfile, getInstagramMessagingProfile, metaWebhookPlatform } from "@/lib/socialMessaging/meta";
import { ingestSocialMessage } from "@/lib/socialMessaging/ingest";
import { dispatchSocialInboxAutoReply } from "@/lib/socialMessaging/dispatchAutoReply";

function validSignature(rawBody: string, signature: string | null, secret: string | undefined) {
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const supplied = Buffer.from(signature);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export async function verifyMetaMessagingWebhook(req: NextRequest, direct = false) {
  const mode = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");
  const verifyToken = direct ? process.env.INSTAGRAM_LOGIN_WEBHOOK_VERIFY_TOKEN : process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (mode === "subscribe" && token && verifyToken && token === verifyToken && challenge) {
    return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return NextResponse.json({ error: "Webhook verification failed." }, { status: 403 });
}

export async function ingestMetaMessagingWebhook(req: NextRequest, direct = false) {
  const secret = direct ? process.env.INSTAGRAM_LOGIN_APP_SECRET : process.env.META_APP_SECRET || process.env.FACEBOOK_APP_SECRET || process.env.INSTAGRAM_APP_SECRET;
  const rawBody = await req.text();
  if (!validSignature(rawBody, req.headers.get("x-hub-signature-256"), secret)) {
    console.warn("Meta messaging webhook rejected", {
      reason: "invalid_signature",
      signaturePresent: Boolean(req.headers.get("x-hub-signature-256")),
      secretConfigured: Boolean(secret),
    });
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 401 });
  }
  let body: {
    object?: string;
    entry?: Array<{
      id?: string;
      changes?: Array<{ field?: string; value?: { item?: string; post_id?: string; media?: { id?: string } } }>;
      messaging?: Array<{
        sender?: { id?: string; name?: string; username?: string };
        recipient?: { id?: string };
        timestamp?: number;
        message?: { mid?: string; text?: string; is_echo?: boolean; attachments?: Array<{ type?: string }> };
      }>;
    }>;
  };
  try { body = JSON.parse(rawBody); } catch { return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 }); }
  const platform = body.object ? metaWebhookPlatform(body.object) : null;
  if (!platform || (direct && platform !== "INSTAGRAM") || !Array.isArray(body.entry)) return NextResponse.json({ received: true });

  if (process.env.META_COMMENTS_ENABLED === "true") {
    const updates = new Map<string, { accountId: string; postId: string }>();
    for (const entry of body.entry) {
      if (!entry.id || !Array.isArray(entry.changes)) continue;
      for (const change of entry.changes) {
        const postId = platform === "INSTAGRAM" && change.field === "comments" ? change.value?.media?.id
          : platform === "FACEBOOK" && change.field === "feed" && change.value?.item === "comment" ? change.value?.post_id : undefined;
        if (typeof postId === "string" && /^[0-9_]{1,100}$/.test(postId)) {
          updates.set(JSON.stringify([entry.id, postId]), { accountId: entry.id, postId });
        }
      }
    }
    if (updates.size) after(async () => {
      await Promise.allSettled([...updates.values()].slice(0, 8).map(async ({ accountId, postId }) => {
        const connections = await db.socialConnection.findMany({
          where: {
            platform, status: "CONNECTED",
            ...(direct ? { tokenScopes: { contains: instagramLoginScopeMarker }, OR: [{ platformAccountId: accountId }, { instagramLoginSubjectId: accountId }] }
              : { platformAccountId: accountId, OR: [{ tokenScopes: null }, { NOT: { tokenScopes: { contains: instagramLoginScopeMarker } } }] }),
          }, take: 2,
        });
        if (connections.length !== 1 || !hasMetaCommentAccess(connections[0]) || !(await canAccessCalendarById(connections[0].calendarId))) return;
        await syncSocialPostComments(connections[0], postId);
      }));
    });
  }

  // Log before database access so processing failures cannot look like an
  // absent delivery. Do not include message contents, IDs, or credentials.
  console.info("Meta messaging webhook accepted", { platform, entries: body.entry.length });
  let messagingEventCount = 0;
  let matchedEntryCount = 0;
  let unmatchedEntryCount = 0;
  let entryWithoutMessagingCount = 0;
  let importedMessageCount = 0;
  let duplicateMessageCount = 0;
  let skippedEventCount = 0;
  for (const entry of body.entry) {
    if (!entry.id || !Array.isArray(entry.messaging)) {
      entryWithoutMessagingCount += 1;
      continue;
    }
    messagingEventCount += entry.messaging.length;
    const connections = direct ? await db.socialConnection.findMany({
      where: {
        platform, status: "CONNECTED", tokenScopes: { contains: "instagram_business_manage_messages" },
        OR: [{ platformAccountId: entry.id }, { instagramLoginSubjectId: entry.id }],
      },
      take: 2,
    }) : null;
    const connection = connections ? (connections.length === 1 ? connections[0] : null) : await db.socialConnection.findFirst({
      where: {
        platform, platformAccountId: entry.id, status: "CONNECTED",
        ...(platform === "INSTAGRAM" ? { OR: [{ tokenScopes: null }, { NOT: { tokenScopes: { contains: instagramLoginScopeMarker } } }] } : {}),
      },
    });
    if (!connection) {
      unmatchedEntryCount += 1;
      continue;
    }
    matchedEntryCount += 1;
    const settings = await db.socialInboxSettings.upsert({
      where: { calendarId: connection.calendarId },
      create: { calendarId: connection.calendarId },
      update: {},
    });
    for (const event of entry.messaging) {
      const isEcho = Boolean(event.message?.is_echo);
      const senderId = isEcho ? event.recipient?.id : event.sender?.id;
      const providerMessageId = event.message?.mid;
      const text = event.message?.text?.trim() || event.message?.attachments?.map((attachment) => `[${attachment.type || "Media"} attachment]`).join(" ") || "";
      if (!senderId || !providerMessageId || !text) { skippedEventCount += 1; continue; }
      if (!isEcho && (senderId === connection.platformAccountId || (direct && senderId === connection.instagramLoginSubjectId))) { skippedEventCount += 1; continue; }
      const messageAt = new Date(Number.isFinite(event.timestamp) ? Number(event.timestamp) : Date.now());
      const conversationKey = {
        socialConnectionId_providerConversationId: {
          socialConnectionId: connection.id,
          providerConversationId: senderId,
        },
      };
      const existingConversation = await db.socialLeadConversation.findUnique({
        where: conversationKey,
        select: { id: true, participantName: true, participantUsername: true, leadStatus: true },
      });
      const savedName = existingConversation?.participantName?.trim();
      const genericNames = ["social contact", "facebook contact", "facebook user", "instagram contact", "instagram account", "instagram user", senderId.toLowerCase()];
      const hasUsableSavedName = Boolean(savedName && !genericNames.includes(savedName.toLowerCase()));
      const senderName = !isEcho ? event.sender?.name?.trim() || null : null;
      const senderUsername = !isEcho ? event.sender?.username?.trim().replace(/^@/, "") || null : null;
      const shouldResolveProfile = !isEcho && connection.accessToken
        && (!hasUsableSavedName || (platform === "INSTAGRAM" && !existingConversation?.participantUsername));
      const profile = shouldResolveProfile
        ? platform === "FACEBOOK"
          ? await getFacebookMessengerProfile({ pageScopedUserId: senderId, pageAccessToken: connection.accessToken! })
          : await getInstagramMessagingProfile({ instagramScopedUserId: senderId, pageAccessToken: connection.accessToken!, ...(direct ? { direct } : {}) })
        : null;
      const participantName = profile?.name || senderName || (hasUsableSavedName ? existingConversation?.participantName : null) || null;
      const participantUsername = profile?.username || senderUsername || existingConversation?.participantUsername || null;
      // Echoes update existing threads but must never manufacture a new lead.
      if (isEcho && !existingConversation) { skippedEventCount += 1; continue; }
      const inserted = await ingestSocialMessage(connection, {
        conversationId: senderId, messageId: providerMessageId, participantId: senderId,
        ...(participantName ? { name: participantName } : {}),
        ...(participantUsername ? { username: participantUsername } : {}),
        text, createdAt: messageAt, outbound: isEcho,
        autoReplyEligible: !isEcho && !!event.message?.text?.trim() && settings.aiAutoReplyEnabled,
      });
      if (inserted) importedMessageCount += 1;
      else duplicateMessageCount += 1;
      if (inserted && !isEcho && settings.aiAutoReplyEnabled) {
        await dispatchSocialInboxAutoReply(
          (await db.socialLeadMessage.findUniqueOrThrow({
            where: {
              conversationId_providerMessageId: {
                conversationId: (await db.socialLeadConversation.findUniqueOrThrow({ where: conversationKey, select: { id: true } })).id,
                providerMessageId,
              },
            },
            select: { id: true },
          })).id,
        );
      }
    }
  }
  if (platform === "INSTAGRAM") {
    // Safe diagnostics only: never log account/user IDs, tokens, or message
    // contents. This distinguishes Meta not delivering, payload shape
    // mismatch, and a connection ID mismatch in production logs.
    console.info("Instagram messaging webhook delivery summary", {
      entries: body.entry.length,
      messagingEvents: messagingEventCount,
      matchedEntries: matchedEntryCount,
      unmatchedEntries: unmatchedEntryCount,
      entriesWithoutMessaging: entryWithoutMessagingCount,
      importedMessages: importedMessageCount,
      duplicateMessages: duplicateMessageCount,
      skippedEvents: skippedEventCount,
    });
  }
  return NextResponse.json({ received: true });
}
