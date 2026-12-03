import type {
  InstagramLoginConnection,
  Prisma,
  SocialConnection,
} from "@prisma/client";
import { db } from "@/lib/db";
import {
  instagramLoginScopeMarker,
  usesInstagramLogin,
} from "@/lib/instagramLoginScopes";

const direct = {
  platform: "INSTAGRAM" as const,
  tokenScopes: { contains: instagramLoginScopeMarker },
};
const disconnected = {
  status: "DISCONNECTED" as const,
  accessToken: null,
  accessTokenExpiresAt: null,
  messagingWebhookSubscribedAt: null,
  messagingWebhookError: null,
};

/** Meta uses OAuth error 190 when the credential it received is revoked,
 * malformed, or otherwise no longer usable.  It is not a retryable publish
 * failure: keeping the channel marked as connected only causes every later
 * scheduled post to fail in the same way. */
export function isInvalidInstagramLoginToken(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    (/OAuthException/i.test(message) &&
      /(?:code=190|code:\s*190|\b190\b)/.test(message)) ||
    /Invalid OAuth access token/i.test(message)
  );
}

export async function requireInstagramLoginReauth(
  connection: Pick<
    SocialConnection,
    "id" | "calendarId" | "platformAccountId" | "accessToken"
  >,
  database: typeof db = db,
  reason = "Instagram Login access expired or was revoked. Reconnect Instagram to continue publishing.",
) {
  await database.socialConnection.updateMany({
    where: {
      id: connection.id,
      calendarId: connection.calendarId,
      platform: "INSTAGRAM",
      status: "CONNECTED",
      accessToken: connection.accessToken,
    },
    data: {
      status: "NEEDS_REAUTH",
      lastSyncError: reason,
      messagingWebhookError: reason,
    },
  });
}

export async function activateInstagramLogin(
  tx: Prisma.TransactionClient,
  account: InstagramLoginConnection,
) {
  // Serialize direct claims on an account so inbound events resolve to one workspace.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`instagram-login:${account.accountId}`}))::text`;
  await tx.$queryRaw`SELECT id FROM "SocialCalendar" WHERE id = ${account.calendarId} FOR UPDATE`;
  const workspace = await tx.socialCalendar.findUniqueOrThrow({
    where: { id: account.calendarId },
    select: { instagramAccountId: true, instagramPageId: true },
  });
  const connections = await tx.socialConnection.findMany({
    where: {
      calendarId: account.calendarId,
      platform: "INSTAGRAM",
      status: "CONNECTED",
    },
  });
  if (
    workspace.instagramPageId ||
    workspace.instagramAccountId ||
    connections.some((connection) => !usesInstagramLogin(connection))
  )
    return null;
  if (
    connections.some(
      (connection) => connection.platformAccountId !== account.accountId,
    ) &&
    (await tx.calendarPost.findFirst({
      where: {
        calendarId: account.calendarId,
        platform: "INSTAGRAM",
        instagramPublishStatus: "PUBLISHING",
      },
      select: { id: true },
    }))
  )
    return null;
  if (
    await tx.socialConnection.findFirst({
      where: {
        ...direct,
        status: "CONNECTED",
        platformAccountId: account.accountId,
        calendarId: { not: account.calendarId },
      },
      select: { id: true },
    })
  )
    return null;

  await tx.socialConnection.updateMany({
    where: {
      ...direct,
      calendarId: account.calendarId,
      platformAccountId: { not: account.accountId },
      status: "CONNECTED",
    },
    data: { ...disconnected, disconnectedAt: new Date() },
  });
  if (
    connections.some(
      (connection) => connection.platformAccountId !== account.accountId,
    )
  ) {
    await tx.calendarPost.updateMany({
      where: {
        calendarId: account.calendarId,
        platform: "INSTAGRAM",
        instagramPublishStatus: "SCHEDULED",
      },
      data: {
        instagramPublishStatus: "NOT_SCHEDULED",
        instagramPublishError:
          "Instagram account changed. Review this post before scheduling again.",
      },
    });
  }
  const data = {
    instagramLoginSubjectId: account.subjectId,
    instagramLoginAuthorizedAt: account.authorizedAt,
    status: "CONNECTED" as const,
    disconnectedAt: null,
    lastSyncError: null,
    accessToken: account.accessToken,
    accessTokenExpiresAt: account.tokenExpiresAt,
    tokenScopes: account.tokenScopes,
    username: account.username,
    accountName: account.username,
    messagingWebhookSubscribedAt: null,
    messagingWebhookError: null,
  };
  return tx.socialConnection.upsert({
    where: {
      calendarId_platform_platformAccountId: {
        calendarId: account.calendarId,
        platform: "INSTAGRAM",
        platformAccountId: account.accountId,
      },
    },
    create: {
      calendarId: account.calendarId,
      platform: "INSTAGRAM",
      platformAccountId: account.accountId,
      ...data,
    },
    update: data,
  });
}

export async function disconnectInstagramLogin(
  tx: Prisma.TransactionClient,
  where: Prisma.InstagramLoginConnectionWhereInput,
) {
  const accounts = await tx.instagramLoginConnection.findMany({
    where,
    select: { id: true, slot: true, calendarId: true, accountId: true },
  });
  for (const account of accounts) {
    // The original filter makes a stale Meta event safe against a later authorization.
    const deleted = await tx.instagramLoginConnection.deleteMany({
      where: { AND: [where, { id: account.id }] },
    });
    if (deleted.count && account.slot === "ACTIVE") {
      const updated = await tx.socialConnection.updateMany({
        where: {
          ...direct,
          calendarId: account.calendarId,
          platformAccountId: account.accountId,
          status: "CONNECTED",
        },
        data: { ...disconnected, disconnectedAt: new Date() },
      });
      if (updated.count)
        await tx.calendarPost.updateMany({
          where: {
            calendarId: account.calendarId,
            platform: "INSTAGRAM",
            instagramPublishStatus: "SCHEDULED",
          },
          data: {
            instagramPublishStatus: "NOT_SCHEDULED",
            instagramPublishError:
              "Instagram was disconnected. Review this post before scheduling again.",
          },
        });
    }
  }
}

export async function eraseInstagramLoginData(
  tx: Prisma.TransactionClient,
  userId: string,
  cutoff: Date,
) {
  const where = {
    ...direct,
    instagramLoginAuthorizedAt: { lt: cutoff },
    OR: [
      { instagramLoginSubjectId: userId },
      { instagramLoginSubjectId: null, platformAccountId: userId },
    ],
  };
  const connections = await tx.socialConnection.findMany({
    where,
    select: { id: true },
  });
  for (const { id } of connections) {
    // Claim only a connection still using this expired authorization and lock it before erasing data.
    const locked = await tx.socialConnection.updateMany({
      where: { ...where, id },
      data: disconnected,
    });
    if (!locked.count) continue;
    await tx.calendarLead.deleteMany({
      where: { socialConversation: { socialConnectionId: id } },
    });
    await tx.socialLeadConversation.deleteMany({
      where: { socialConnectionId: id },
    });
    await tx.socialConnection.delete({ where: { id } });
  }
}

export async function refreshInstagramLoginConnection(
  connection: SocialConnection,
  database: typeof db = db,
) {
  if (!usesInstagramLogin(connection)) return connection;
  if (connection.status !== "CONNECTED" || !connection.accessToken)
    throw new Error("Reconnect Instagram Login.");
  const remaining =
    (connection.accessTokenExpiresAt?.getTime() ?? 0) - Date.now();
  if (remaining <= 0)
    throw new Error("Instagram Login has expired. Reconnect the account.");
  if (remaining > 7 * 24 * 60 * 60 * 1000) return connection;
  const url = new URL("https://graph.instagram.com/refresh_access_token");
  url.search = new URLSearchParams({
    grant_type: "ig_refresh_token",
    access_token: connection.accessToken,
  }).toString();
  const response = await fetch(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  const data = await response?.json().catch(() => null);
  if (
    !response?.ok ||
    typeof data?.access_token !== "string" ||
    !data.access_token ||
    !Number.isSafeInteger(data.expires_in) ||
    data.expires_in <= 0
  ) {
    if (
      data?.error?.code === 190 ||
      /Invalid OAuth access token/i.test(data?.error?.message ?? "")
    ) {
      await requireInstagramLoginReauth(connection, database);
      throw new Error(
        "Instagram Login access is no longer valid. Reconnect the account.",
      );
    }
    if (remaining > 60000) return connection;
    throw new Error(
      "Instagram Login could not be renewed. Reconnect the account.",
    );
  }
  const expiresAt = new Date(Date.now() + data.expires_in * 1000);
  return database.$transaction(async (tx) => {
    const pendingUpdate = await tx.instagramLoginConnection.updateMany({
      where: {
        calendarId: connection.calendarId,
        slot: "ACTIVE",
        accountId: connection.platformAccountId,
        accessToken: connection.accessToken!,
      },
      data: { accessToken: data.access_token, tokenExpiresAt: expiresAt },
    });
    if (pendingUpdate.count)
      await tx.socialConnection.updateMany({
        where: {
          ...direct,
          id: connection.id,
          status: "CONNECTED",
          accessToken: connection.accessToken,
        },
        data: {
          accessToken: data.access_token,
          accessTokenExpiresAt: expiresAt,
        },
      });
    const current = await tx.socialConnection.findUniqueOrThrow({
      where: { id: connection.id },
    });
    if (
      !usesInstagramLogin(current) ||
      current.status !== "CONNECTED" ||
      !current.accessToken
    )
      throw new Error("Instagram connection changed. Try again.");
    return current;
  });
}
