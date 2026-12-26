import { marketingQuery } from "@/lib/content/editorial";
import { isFreeWorkspaceTrial } from "@/lib/contentWorkspacePolicy";
import { trialAiCreditNotice, trialBulkGenerationNotice, trialContentDraftCost, WORKSPACE_TRIAL_MAX_DRAFTS, WORKSPACE_TRIAL_INSTRUCTION_LIMIT } from "@/lib/contentWorkspaceEntitlements";
import { notifyCalendarWorkflow } from "@/lib/calendarWorkflowEmails";
import { brandPersonalityDocumentId } from "@/lib/knowledge/brandPersonality";
import { databaseUnavailable } from "@/lib/databaseAvailability";
import { ContentGenerationError } from "@/lib/content/generationError";
import { AiProviderError } from "@/lib/content/providerError";
import { checkBriefStorage } from "@/lib/content/briefStorage";
import { scheduledContentDate, generationCount } from "@/lib/content/schedule";
import { parseCreativeBrief } from "@/lib/content/brief";
import { recentContentMemory } from "@/lib/content/creativeGeneration";
import { sourceFingerprint } from "@/lib/knowledge/retrieval";
import { getBusinessKnowledgeContext } from "@/lib/knowledge/context";
import { complimentaryAccessSelect } from "@/lib/complimentaryAccess";
import { calendarFeatureGate } from "@/lib/calendarPermissions";
import { NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { hasCalendarPermission } from "@/lib/calendarPermissions";
import { consumeAiGeneration, getContentWorkspacePlan } from "@/lib/contentWorkspaceUsage";
import { generateContentCalendar } from "@/lib/openai";
import type { Prisma, SocialPlatform } from "@prisma/client";

const VALID_PLATFORMS: SocialPlatform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK", "X", "LINKEDIN"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isRealDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export async function generateCalendarDrafts(req: NextRequest, { params }: { params: Promise<{ id: string }> }, creator: { id: string }, jobId?: string) {
  const { id } = await params;
  if (!(await hasCalendarPermission(creator.id, id, "ai.generate"))) {
    return NextResponse.json({ error: "You don't have permission to generate content on this calendar" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "The generation request must contain valid JSON." }, { status: 400 });
  }

  if (body.usePerformanceRecommendations === true) {
    const featureLock = await calendarFeatureGate(id, "performanceRecommendations");
    if (featureLock) return featureLock;
  }

  const { startDate, endDate, platforms, postsPerWeek, customInstructions, contentStrategy, contentGroups, scheduleStrategy, platformSchedules } = body;
  if (!isRealDate(startDate) || !isRealDate(endDate) || endDate < startDate) {
    return NextResponse.json({ error: "Choose a valid start and end date." }, { status: 400 });
  }
  if (!Array.isArray(platforms) || platforms.length === 0 || platforms.some((value) => !VALID_PLATFORMS.includes(value as SocialPlatform))) {
    return NextResponse.json({ error: "Choose at least one valid platform." }, { status: 400 });
  }
  if (postsPerWeek !== undefined && (typeof postsPerWeek !== "number" || !Number.isFinite(postsPerWeek) || postsPerWeek < 1 || postsPerWeek > 14)) {
    return NextResponse.json({ error: "Posts per week must be between 1 and 14." }, { status: 400 });
  }
  if (customInstructions !== undefined && typeof customInstructions !== "string") {
    return NextResponse.json({ error: "Custom instructions must be text." }, { status: 400 });
  }
  if (contentStrategy !== undefined && !["SAME_CONTENT", "DIFFERENT_CONTENT", "CUSTOM_GROUPS"].includes(contentStrategy as string)) {
    return NextResponse.json({ error: "Choose a valid content strategy." }, { status: 400 });
  }
  if (scheduleStrategy !== undefined && !["SAME_TIME", "SAME_DAY", "CUSTOM"].includes(scheduleStrategy as string)) {
    return NextResponse.json({ error: "Choose a valid schedule strategy." }, { status: 400 });
  }
  const schedules = platformSchedules && typeof platformSchedules === "object" && !Array.isArray(platformSchedules)
    ? platformSchedules as Record<string, { date?: unknown; time?: unknown }>
    : {};
  for (const platform of platforms as string[]) {
    const schedule = schedules[platform];
    if (schedule && (typeof schedule !== "object" || (schedule.time !== undefined && (typeof schedule.time !== "string" || !TIME_RE.test(schedule.time))) || (schedule.date !== undefined && !isRealDate(schedule.date)))) {
      return NextResponse.json({ error: `Choose a valid date and time for ${platform}.` }, { status: 400 });
    }
  }
  if (contentGroups !== undefined && (!Array.isArray(contentGroups) || contentGroups.some((group) => !Array.isArray(group) || group.some((platform) => typeof platform !== "string")))) {
    return NextResponse.json({ error: "Content groups are malformed." }, { status: 400 });
  }

  const supportedObjectives = [
    "Brand Awareness", "Engagement", "Audience Education",
    "Lead Generation", "Product Adoption", "Sales / Conversion",
  ];

  let campaignObjective: string | undefined;

  if (body.campaignObjective !== undefined &&
      (typeof body.campaignObjective !== "string" ||
       body.campaignObjective.length > 300)) {
    return NextResponse.json({ error: "Choose a concise campaign objective." }, { status: 400 });
  }

  if (body.campaignObjectives !== undefined) {
    const values = body.campaignObjectives;

    if (!Array.isArray(values) ||
        values.length > supportedObjectives.length ||
        values.some(value => typeof value !== "string" || !supportedObjectives.includes(value))) {
      return NextResponse.json({ error: "Choose valid content objectives." }, { status: 400 });
    }

    const selected = [...new Set(values as string[])];
    const primary = body.primaryObjective;

    if (primary !== undefined &&
        (typeof primary !== "string" || !selected.includes(primary))) {
      return NextResponse.json({ error: "The primary objective must be selected." }, { status: 400 });
    }

    campaignObjective = selected.length
      ? `Objectives: ${selected.join("; ")}.${primary ? ` Primary: ${primary}.` : " Balance selected objectives."}`
      : undefined;
  } else {
    if (body.primaryObjective !== undefined) {
      return NextResponse.json({ error: "Select objectives before choosing a primary objective." }, { status: 400 });
    }
    campaignObjective = typeof body.campaignObjective === "string"
      ? body.campaignObjective.trim() || undefined
      : undefined;
  }

  let expectedDrafts: number;
  try {
    expectedDrafts = generationCount(String(startDate), String(endDate), (postsPerWeek as number|undefined) ?? 3, platforms as string[], contentStrategy as string|undefined, contentGroups as string[][]|undefined).drafts;
    scheduledContentDate(String(startDate), "09:00", typeof body.timeZone === "string" ? body.timeZone : "UTC");
    if (!expectedDrafts) throw Error("No publishing slots fall in this range.");

  } catch(error) { return NextResponse.json({error:error instanceof Error?error.message:"Invalid publishing rhythm."},{status:400}); }
  const calendar = await db.socialCalendar.findUnique({ where: { id } });
  if (!calendar) return NextResponse.json({ error: "Calendar not found" }, { status: 404 });
  if (!await db.calendarBusinessDocument.count({ where: { calendarId: id, id: { not: brandPersonalityDocumentId(id) }, extractedText: { not: null } } })) {
    return NextResponse.json({ error: "Upload at least one business document first, so the AI understands what to create content about" }, { status: 400 });
  }
  const owner = await db.creator.findUnique({
    where: { id: calendar.managerId },
    select: { id: true, contentWorkspacePlan: true, contentWorkspaceBillingStatus: true, contentWorkspaceBillingCycle: true, contentWorkspaceTrialEndsAt: true, ...complimentaryAccessSelect, isComped: true, compedUntil: true },
  });
  if (!owner) return NextResponse.json({ error: "Calendar owner not found" }, { status: 404 });

  if (typeof body.knowledgeSourceHash === "string") {
    const currentSources = await db.calendarBusinessDocument.findMany({ where: { calendarId: id }, select: { id: true, originalName: true, extractedText: true, websiteUrl: true } });
    if (sourceFingerprint(currentSources) !== body.knowledgeSourceHash) return NextResponse.json({ code: "KNOWLEDGE_CHANGED", error: "Business knowledge changed while this request was waiting. Please generate again so we can check the current facts. No generation allowance was used." }, { status: 409 });
  }

  if (!await checkBriefStorage(db, id)) {
    return NextResponse.json({
      code: "AI_STORAGE_NOT_READY",
      error: "Content storage is not ready. The administrator must regenerate Prisma, apply the creative briefs database migration if pending, and restart the application. No generation allowance was used.",
    }, { status: 503 });
  }

  const plan = getContentWorkspacePlan(owner);
  if (isFreeWorkspaceTrial(owner)) {
    if (expectedDrafts > WORKSPACE_TRIAL_MAX_DRAFTS) {
      return NextResponse.json(trialBulkGenerationNotice, { status: 403 });
    }
    if (typeof customInstructions === "string" && customInstructions.length > WORKSPACE_TRIAL_INSTRUCTION_LIMIT) {
      return NextResponse.json({ error: "Keep trial content instructions to 3,000 characters or fewer." }, { status: 400 });
    }
  }
  console.info("AI_GENERATION_STAGE", { jobId, stage: "allowance" });
  const consumed = await consumeAiGeneration(owner.id, trialContentDraftCost(expectedDrafts));
  if (!consumed.allowed) {
    if (consumed.freeTrial) return NextResponse.json(trialAiCreditNotice(consumed.remaining), { status: 403 });
    return NextResponse.json({
      error: `Your AI allowance of ${consumed.limit} generations is unavailable or used up. Upgrade your plan or wait for your next monthly allowance.`,
      code: "AI_GENERATION_LIMIT_REACHED", plan,
    }, { status: 403 });
  }

  let generationPhase = "generation";
  try {
    console.info("AI_GENERATION_STAGE", { jobId, stage: "knowledge_and_generation" });
    const ideas = await generateContentCalendar({
      clientName: calendar.clientName,
      recentContent: await recentContentMemory(id),
      campaignObjective,
      businessSummary: await getBusinessKnowledgeContext(id, marketingQuery(campaignObjective, customInstructions), "content", { publicationDates:[startDate,endDate], platforms: platforms as string[], contentStrategy: contentStrategy as string | undefined }),
      startDate,
      endDate,
      postsPerWeek: (postsPerWeek as number | undefined) ?? 3,
      platforms: platforms as SocialPlatform[],
      customInstructions: typeof customInstructions === "string" && customInstructions.trim() ? customInstructions.trim() : undefined,
      contentStrategy: contentStrategy as "SAME_CONTENT" | "DIFFERENT_CONTENT" | "CUSTOM_GROUPS" | undefined,
      contentGroups: contentGroups as string[][] | undefined,
      scheduleStrategy: scheduleStrategy as "SAME_TIME" | "SAME_DAY" | "CUSTOM" | undefined,
      platformSchedules: schedules as Record<string, { date: string; time: string }>,
      onBatch: async (_batchPosts: unknown[], completed: number, total: number) => {
        if (jobId) {
          await db.aiGenerationJob.update({
            where: { id: jobId },
            data: {
              result: {
                inProgress: true,
                completedCount: completed,
                totalCount: expectedDrafts || total,
              },
            },
          }).catch(() => {});
        }
      },
    });
    generationPhase = "validation";
    console.info("AI_GENERATION_STAGE", { jobId, stage: "validation", count: ideas.length });
    for (const idea of ideas) {
      let brief;
      try { brief = parseCreativeBrief(idea.creativeBrief); }
      catch { throw new ContentGenerationError("AI_CONTENT_INVALID", "Generated content is missing required fields. No incomplete drafts were saved."); }
      if (brief.version !== 2 || !brief.objective.trim() || !brief.targetAudience.trim()) {
        throw new ContentGenerationError("AI_CONTENT_INVALID", "Generated content is missing its objective or target audience. No incomplete drafts were saved.");
      }
    }
    if (ideas.length !== expectedDrafts) throw new Error("The generated draft count does not match the planned publishing slots.");
    const dailySlots = new Map<string,number>();
    const plannedSlots = generationCount(String(startDate),String(endDate),(postsPerWeek as number|undefined)??3,platforms as string[],contentStrategy as string|undefined,contentGroups as string[][]|undefined).slots;
    const remaining=new Map<string,number>();for(const day of plannedSlots)for(const platform of platforms as string[]){const key=`${platform}:${day}`;remaining.set(key,(remaining.get(key)||0)+1);}
    for(const idea of ideas){const key=`${idea.platform}:${idea.postDate}`;if(!remaining.get(key))throw Error("Generated content does not match the planned dates and platforms.");remaining.set(key,remaining.get(key)!-1);}

    const commentAutomation = await db.socialInboxSettings?.findUnique({ where: { calendarId: id }, select: { commentAutoReplyEnabled: true } });
    const rows = ideas.map((idea) => {
      if (!isRealDate(idea.postDate)) throw new Error("The generated content contains an invalid date. Please try again.");
      const postTime = schedules[idea.platform]?.time ?? "09:00";
      if (typeof postTime !== "string" || !TIME_RE.test(postTime)) throw new Error(`The scheduled time for ${idea.platform} is invalid.`);
      const slotKey = `${idea.platform}:${idea.postDate}`;
      const ordinal = dailySlots.get(slotKey) || 0; dailySlots.set(slotKey, ordinal+1);
      const postDate = scheduledContentDate(idea.postDate,postTime,typeof body.timeZone==="string"?body.timeZone:"UTC",ordinal);
      if (!Number.isFinite(postDate.getTime())) throw new Error(`The scheduled date for ${idea.platform} is invalid.`);
      return {
        calendarId: id, postDate, platform: idea.platform,
        ...(idea.creativeBrief ? {creativeBrief:parseCreativeBrief(idea.creativeBrief) as unknown as Prisma.InputJsonValue} : {}),
        postType: idea.postType || null, category: idea.category || null,
        hook: idea.hook || null, script: idea.script || null,
        caption: idea.caption || null, contentIdea: idea.contentIdea || null,
        cta: idea.cta || null, hashtags: idea.hashtags || null, isAiDraft: true,
        ...(commentAutomation?.commentAutoReplyEnabled && (["INSTAGRAM", "FACEBOOK"].includes(idea.platform) || (idea.platform === "TIKTOK" && process.env.TIKTOK_COMMENTS_ENABLED === "true")) ? { commentAutoReplySince: new Date() } : {}),
      };
    });

  // Two bulk writes atomically preserve the initial brief and its version history.
generationPhase = "persistence";
console.info("AI_GENERATION_STAGE", { jobId, stage: "saving_drafts" });
const posts = await db.$transaction(async tx=>{
  const created=await tx.calendarPost.createManyAndReturn({data:rows});
  const snapshots=created.filter(post=>post.creativeBrief).map(post=>({postId:post.id,generationNumber:1,postDate:post.postDate,platform:post.platform,postType:post.postType,category:post.category,hook:post.hook,script:post.script,caption:post.caption,contentIdea:post.contentIdea,cta:post.cta,hashtags:post.hashtags,creativeBrief:post.creativeBrief as Prisma.InputJsonValue}));
  if(snapshots.length)await tx.calendarPostAiGeneration.createMany({data:snapshots});
  return created;
},{timeout:20000});

console.info("AI_GENERATION_STAGE", { jobId, stage: "notification" });
await notifyCalendarWorkflow({
  kind: "generated", calendarId: id, actorId: creator.id, key: jobId ?? posts[0]?.id ?? "",
  postIds: posts.map(post => post.id), range: [startDate, endDate],
});

return NextResponse.json({
  created: posts.length,
  posts,
  aiGenerationsRemaining: null,
});

  } catch (error) {
  console.error("[Calendar AI Generation] Failed", {
    calendarId: id,
    creatorId: creator.id,
    phase: generationPhase,
    errorType: error instanceof Error ? error.name : "UnknownError",
    errorMessage: error instanceof Error ? error.message : String(error),
    errorStack: error instanceof Error ? error.stack : undefined,
    code: typeof error === "object" && error !== null && "code" in error ? String(error.code) : undefined,
    stack: error
  });

  try {
    if (!consumed.freeTrial) await db.contentWorkspaceUsage.updateMany({
      where: {
        creatorId: owner.id, cycleStart: consumed.cycleStart,
        aiGenerationsUsed: { gt: 0 },
      },
      data: {
        aiGenerationsUsed: { decrement: 1 },
      },
    });
  } catch (refundError) {
    console.error("[Calendar AI Generation] Allowance refund failed", {
      calendarId: id,
      creatorId: owner.id,
      errorType: refundError instanceof Error ? refundError.name : "UnknownError",
    });
  }

  if (error instanceof Error && error.name === "KnowledgeCoverageError") {
    return NextResponse.json({ code: "KNOWLEDGE_COVERAGE_REQUIRED", error: error.message }, { status: 422 });
  }

  if (error instanceof AiProviderError) {
    return NextResponse.json({ code: error.code, error: error.message, requestId: error.requestId }, { status: error.status === 429 ? 429 : 502 });
  }

  if (error instanceof ContentGenerationError) {
    return NextResponse.json({ code: error.code, error: error.message }, { status: 422 });
  }

  if (databaseUnavailable(error)) {
    return NextResponse.json({ code: "AI_STORAGE_TEMPORARILY_UNAVAILABLE", error: "The database became unavailable during generation or saving. Check your drafts before starting another batch." }, { status: 503 });
  }

  const timedOut =
    error instanceof Error &&
    (["TimeoutError", "AbortError"].includes(error.name) ||
      error.message.includes("Transaction already closed") ||
      error.message.includes("Transaction API error"));

  return NextResponse.json(
    {
      error: timedOut
        ? "Content generation took too long. Please try again."
        : "We couldn't complete content generation. Please try again.",
    },
    { status: timedOut ? 504 : 502 }
  );
}
}
