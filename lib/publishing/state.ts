import type { CalendarPost, InstagramPublishStatus, Prisma, SocialPlatform } from "@prisma/client";

export const PUBLISHING_PLATFORMS: SocialPlatform[] = ["INSTAGRAM", "TIKTOK", "FACEBOOK", "LINKEDIN", "X"];
export function statusField(platform: SocialPlatform) {
  return platform === "INSTAGRAM" ? "instagramPublishStatus" : platform === "TIKTOK" ? "tikTokPublishStatus" : "publishStatus";
}
export function publishingStatus(post: Pick<CalendarPost, "platform" | "instagramPublishStatus" | "tikTokPublishStatus" | "publishStatus">) {
  return post[statusField(post.platform)];
}
export function statusWhere(platform: SocialPlatform, status: InstagramPublishStatus): Prisma.CalendarPostWhereInput {
  return { platform, [statusField(platform)]: status };
}
export function statusUpdate(platform: SocialPlatform, status: InstagramPublishStatus, error: string | null = null): Prisma.CalendarPostUpdateManyMutationInput {
  const errorField = platform === "INSTAGRAM" ? "instagramPublishError" : platform === "TIKTOK" ? "tikTokPublishError" : "publishError";
  return { [statusField(platform)]: status, [errorField]: error };
}
export function buildCaption(post: { caption: string | null; cta?: string | null; hashtags?: string | null; taggedAccounts?: string | null; linkUrl?: string | null }) {
  const mentions = post.taggedAccounts?.split(/[\s,]+/).filter(Boolean).map(value => value.startsWith("@") ? value : `@${value}`).join(" ");
  const caption = post.caption?.trim();
  const cta = post.cta?.trim();
  const lastLine = caption?.split(/\r?\n/).at(-1)?.trim();
  return [caption, mentions, cta === lastLine ? undefined : cta, post.hashtags, post.linkUrl].map(value => value?.trim()).filter(Boolean).join("\n\n");
}
export function validatePublishContent(platform: SocialPlatform, assets: { mediaType: string }[], caption: string, postType?: string | null, executionReady = true) {
  if (!executionReady && !assets.length) throw new Error("This creative brief needs finished copy or the required media before publishing. Open Creative development to prepare it.");
  if (!PUBLISHING_PLATFORMS.includes(platform)) throw new Error("Publishing is not available for this channel.");
  if (/story/i.test(postType ?? "")) throw new Error("Automatic Story publishing is not supported for this channel. Choose a feed post or video.");
  if (assets.some(asset => !["PHOTO", "VIDEO"].includes(asset.mediaType))) throw new Error("Only photos and videos can be published through this integration.");
  const videos = assets.filter(asset => asset.mediaType === "VIDEO").length;
  if (platform !== "INSTAGRAM" && videos && (videos !== 1 || assets.length !== 1)) throw new Error("Choose one video, or a collection of photos. Mixed media and multiple videos are not supported for this channel.");
  if (!assets.length && (!caption.trim() || ["INSTAGRAM", "TIKTOK"].includes(platform))) throw new Error("Add content before publishing this post.");
  const photoLimit = platform === "TIKTOK" ? 35 : platform === "X" ? 4 : platform === "LINKEDIN" ? 20 : 10;
  if (assets.length > photoLimit) throw new Error(`This channel supports at most ${photoLimit} attachments per post.`);
  const captionLimit = platform === "TIKTOK" ? (videos ? 2200 : 4000) : platform === "LINKEDIN" ? 3000 : platform === "INSTAGRAM" ? 2200 : 63206;
  if (caption.length > captionLimit) throw new Error(`Shorten the caption to ${captionLimit} characters or fewer.`);
}

export type InstagramOptions = {
  feed: boolean;
  frame: string;
  cover: string;
  location: string;
  collaborators: string;
};

export function instagramOptions(raw?: unknown): InstagramOptions {
  const defaults = { feed: true, frame: "", cover: "", location: "", collaborators: "" };
  if (raw == null) return defaults;
  if (typeof raw !== "string" || raw.length > 1024) throw Error("Invalid Instagram options");
  const value = JSON.parse(raw);
  if (!value || Object.keys(value).some(key => !Object.hasOwn(defaults,key))) throw Error("Invalid Instagram options");
  const opts: InstagramOptions = {...defaults,...value};
  const {feed,frame,cover,location,collaborators} = opts;
  if(typeof feed !== "boolean" || [frame,cover,location,collaborators].some(x=>typeof x !== "string")) throw Error("Invalid Instagram options");
  if(location && !/^\d{1,25}$/.test(location)) throw Error("Use a numeric Facebook place ID");
  if(frame && (!/^\d{1,3}(\.\d{1,3})?$/.test(frame) || Number(frame)>=900 || cover)) throw Error("Choose a single cover or frame in seconds");
  const users = collaborators.split(/[\s,]+/).filter(Boolean);
  if(users.length>3 || users.some(x=>!/^@?[\w.]{1,30}$/.test(x)) || new Set(users.map(x=>x.replace(/^@/,"").toLowerCase())).size!==users.length) throw Error("Choose up to three distinct Instagram usernames");
  return opts;
}

// Covers must belong to the approved post. Never accept arbitrary cover URLs.
export function instagramPlan<T extends {id:string;mediaType:string;fileKey:string}>(raw:unknown, assets:T[], urls:string[]) {
  const opts = instagramOptions(raw);
  const cover = assets.findIndex(a=>a.id===opts.cover);
  if(opts.cover && (cover<0 || assets[cover].mediaType!=="PHOTO" || !/\.jpe?g$/i.test(assets[cover].fileKey) || !urls[cover])) throw Error("Attach a JPEG cover to this Reel");
  const items = assets.map((asset,i)=>({asset,url:urls[i]})).filter((_,i)=>i!==cover);
  const reel = items.length===1 && items[0].asset.mediaType==="VIDEO";
  if(!reel && (opts.frame || opts.cover || !opts.feed)) throw Error("Reel options require a single video");
  const users = opts.collaborators.split(/[\s,]+/).filter(Boolean).map(x=>x.replace(/^@/,""));
  const fields = {
    ...(reel?{share_to_feed:opts.feed}:{}),
    ...(opts.frame?{thumb_offset:Math.round(Number(opts.frame)*1000)}:{}),
    ...(opts.cover?{cover_url:urls[cover]}:{}),
    ...(opts.location?{location_id:opts.location}:{}),
    ...(users.length?{collaborators:users}:{})
  };
  return {items,fields};
}
