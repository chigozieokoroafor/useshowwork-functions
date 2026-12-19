import {
  isInvalidInstagramLoginToken,
  refreshInstagramLoginConnection,
  requireInstagramLoginReauth,
} from "@/lib/instagramLoginConnection";
import {
  usesInstagramLogin,
  hasInstagramScope,
} from "@/lib/instagramLoginScopes";
import { buildCaption, instagramPlan } from "@/lib/publishing/state";
import {
  publishingIntegrationInstalled,
  invokePublishingEntrypoint,
  assertLegacyPublishingAllowed,
} from "@/lib/publishing/applicationBoundary";
import type { Prisma } from "@prisma/client";
import { db as defaultDb } from "@/lib/db";
import { publicUrlFor } from "@/lib/r2";
import { recordPublishedSocialPost } from "@/lib/socialReporting";
import {
  createMediaContainer,
  createCarouselContainer,
  waitForContainerReady,
  publishContainer,
  getMediaPermalink,
} from "@/lib/instagram";

/**
 * Publishes one CalendarPost to Instagram — single image, single
 * video, or a carousel of several assets, decided purely by how many
 * assets the post actually has. Always updates the post's own
 * instagramPublishStatus/instagramPublishedAt/instagramMediaId/
 * instagramPermalink/instagramPublishError fields as its very last
 * step, success or failure, so nothing calling this ever needs its
 * own separate error-handling — the post record itself is always the
 * source of truth for what happened.
 */
/** Explicit database port for isolated/staged workers; the default export path is unchanged. */
export function createInstagramPublisher(
  database: typeof defaultDb,
  reporting: typeof recordPublishedSocialPost = recordPublishedSocialPost,
  preload?: (
    id: string,
  ) => Promise<Prisma.CalendarPostGetPayload<{
    include: {
      assets: true;
      calendar: { include: { socialConnections: true } };
    };
  }> | null>,
  complete: (operation: () => Promise<void>) => Promise<void> = (operation) =>
    operation(),
  onConfirmed?: (data: Record<string, string>) => void,
) {
  const db = database;
  const reportPublished = reporting;
  return async function publishPostToInstagram(postId: string): Promise<void> {
    /* canonical-integration-boundary */ if (publishingIntegrationInstalled()) {
      await assertLegacyPublishingAllowed(
        "lib/instagramPublishing.ts#publishPostToInstagram@57",
      );
    } /* end-canonical-integration-boundary */

    const post = preload
      ? await preload(postId)
      : await db.calendarPost.findUnique({
          where: { id: postId },
          include: {
            assets: { orderBy: { displayOrder: "asc" } },
            calendar: {
              select: {
                id: true,
                instagramAccountId: true,
                instagramAccessToken: true,
                instagramTokenExpiresAt: true,
                socialConnections: {
                  where: { platform: "INSTAGRAM", status: "CONNECTED" },
                  take: 1,
                },
              },
            },
          },
        });

    if (!post) throw new Error("Post not found");
    if (
      post.internalReviewStatus !== "APPROVED" ||
      post.approvalStatus !== "APPROVED" ||
      post.isAiDraft
    )
      throw new Error(
        "Internal and client approval are required before publishing.",
      );

    let publishRequested = false;
    const fail = async (message: string) => {
      await db.calendarPost.update({
        where: { id: postId },
        data: {
          instagramPublishStatus: "FAILED",
          instagramPublishError: message,
          // The durable worker that supplies a snapshot releases its own claim.
          ...(!preload && !publishRequested
            ? { publishWorkerStartedAt: null }
            : {}),
        },
      });
    };

    let normalizedConnection = post.calendar.socialConnections[0];
    if (
      !preload &&
      normalizedConnection &&
      usesInstagramLogin(normalizedConnection)
    ) {
      try {
        normalizedConnection = await refreshInstagramLoginConnection(
          normalizedConnection,
          db,
        );
      } catch {
        return fail(
          "Instagram Login could not be renewed. Reconnect the account.",
        );
      }
    }
    const direct =
      !!normalizedConnection && usesInstagramLogin(normalizedConnection);
    const instagramAccountId =
      normalizedConnection?.platformAccountId ??
      post.calendar.instagramAccountId;
    const instagramAccessToken =
      normalizedConnection?.accessToken ?? post.calendar.instagramAccessToken;
    const instagramTokenExpiresAt =
      normalizedConnection?.accessTokenExpiresAt ??
      post.calendar.instagramTokenExpiresAt;

    if (!instagramAccountId || !instagramAccessToken) {
      return fail(
        "This calendar's Instagram connection was removed before this post could publish.",
      );
    }
    if (
      instagramTokenExpiresAt &&
      instagramTokenExpiresAt.getTime() <= Date.now()
    ) {
      return fail(
        "Instagram connection has expired — reconnect Instagram on this calendar to keep publishing.",
      );
    }
    if (
      direct &&
      !hasInstagramScope(
        normalizedConnection?.tokenScopes,
        "instagram_business_content_publish",
      )
    ) {
      return fail("Reconnect Instagram Login and grant publishing access.");
    }
    if (post.assets.length === 0) {
      return fail("This post has no uploaded content to publish.");
    }

    if (post.creativeBrief && !post.caption?.trim() && !post.assets.length)
      throw new Error(
        "Add finished media to this creative brief before publishing.",
      );
    const caption = buildCaption({ ...post, linkUrl: undefined });

    try {
      let mediaId: string;

      const {items,fields}=instagramPlan(post.instagramOptions,post.assets,post.assets.map(a=>publicUrlFor(a.fileKey)));
      const options=Object.fromEntries(Object.entries(fields).map(([key,value])=>[key,Array.isArray(value)?JSON.stringify(value):String(value)]));
      if (items.length === 1) {
        // Single image or video.
        const asset = items[0].asset;
        const isVideo = asset.mediaType === "VIDEO";
        const containerId = await createMediaContainer({
          igUserId: instagramAccountId,
          pageAccessToken: instagramAccessToken,
          ...(direct ? { direct } : {}),
          imageUrl: isVideo ? undefined : publicUrlFor(asset.fileKey),
          videoUrl: isVideo ? publicUrlFor(asset.fileKey) : undefined,
          caption,
          options,
        });
        await waitForContainerReady(
          containerId,
          instagramAccessToken,
          isVideo ? 20 : 15,
          direct,
          isVideo ? 15_000 : 3_000,
        );
        publishRequested = true;
        mediaId = await publishContainer(
          instagramAccountId,
          containerId,
          instagramAccessToken,
          direct,
        );
      } else {
        // Carousel — one child container per asset (no caption on any
        // of them), then a parent container that groups them together
        // and carries the actual caption.
        const childContainerIds: string[] = [];
        for (const asset of post.assets) {
          const isVideo = asset.mediaType === "VIDEO";
          const childId = await createMediaContainer({
            igUserId: instagramAccountId,
            pageAccessToken: instagramAccessToken,
            ...(direct ? { direct } : {}),
            imageUrl: isVideo ? undefined : publicUrlFor(asset.fileKey),
            videoUrl: isVideo ? publicUrlFor(asset.fileKey) : undefined,
            isCarouselItem: true,
          });
          await waitForContainerReady(
            childId,
            instagramAccessToken,
            isVideo ? 20 : 15,
            direct,
            isVideo ? 15_000 : 3_000,
          );
          childContainerIds.push(childId);
        }
        const carouselContainerId = await createCarouselContainer({
          igUserId: instagramAccountId,
          pageAccessToken: instagramAccessToken,
          ...(direct ? { direct } : {}),
          childContainerIds,
          caption,
          options,
        });
        await waitForContainerReady(
          carouselContainerId,
          instagramAccessToken,
          15,
          direct,
          3_000,
        );
        publishRequested = true;
        mediaId = await publishContainer(
          instagramAccountId,
          carouselContainerId,
          instagramAccessToken,
          direct,
        );
      }

      const permalink = await getMediaPermalink(
        mediaId,
        instagramAccessToken,
        direct,
      );

      onConfirmed?.({
        instagramPublishStatus: "PUBLISHED",
        instagramPublishedAt: new Date().toISOString(),
        instagramMediaId: mediaId,
        ...(permalink ? { instagramPermalink: permalink } : {}),
      });
      await complete(async () => {
        await db.calendarPost.update({
          where: { id: postId },
          data: {
            instagramPublishStatus: "PUBLISHED",
            instagramPublishedAt: new Date(),
            instagramMediaId: mediaId,
            instagramPermalink: permalink,
            instagramPublishError: null,
          },
        });
        try {
          await reportPublished({
            calendarId: post.calendarId,
            calendarPostId: post.id,
            platform: "INSTAGRAM",
            platformAccountId: instagramAccountId,
            platformPostId: mediaId,
            permalink,
            publishedAt: new Date(),
            platformPostType:
              post.postType ??
              (post.assets.length > 1
                ? "CAROUSEL"
                : (post.assets[0]?.mediaType ?? null)),
          });
        } catch (reportingError) {
          // A reporting persistence issue must not turn a successfully published
          // platform post into a false publishing failure.
          console.error(
            `Could not link Instagram post ${postId} to reporting:`,
            reportingError,
          );
        }
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to publish to Instagram";
      console.error(`Instagram publish failed for post ${postId}:`, err);
      if (direct && normalizedConnection && isInvalidInstagramLoginToken(err)) {
        await requireInstagramLoginReauth(normalizedConnection, db);
        await fail(
          "Instagram Login access is no longer valid. Reconnect Instagram, then schedule this post again.",
        );
        return;
      }
      await fail(message);
    }
  };
}

export async function publishPostToInstagram(postId: string): Promise<void> {
  return createInstagramPublisher(defaultDb)(postId);
}
