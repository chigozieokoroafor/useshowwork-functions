/**
 * Marketing Workspace subscription entitlements.
 *
 * IMPORTANT:
 * - Engage is a separate package and is deliberately excluded from the Marketing plan ranking.
 * - Portfolio billing uses lib/subscriptionTiers.ts and is completely separate.
 * - AI is included in these plans; there is no separate AI subscription.
 *
 * Keep all Marketing Workspace limits here so plan changes can be made
 * without rewriting billing or feature-enforcement logic.
 */

export type ContentWorkspacePlan = "CREATOR" | "GROWTH" | "STUDIO" | "UNLIMITED" | "ENGAGE";

export const WORKSPACE_TRIAL_AI_CREDIT_LIMIT = 10;
export const WORKSPACE_TRIAL_PLAN_COST = 3;
export const WORKSPACE_TRIAL_MAX_DRAFTS = 3;
export const WORKSPACE_TRIAL_INSTRUCTION_LIMIT = 3000;

export function trialContentDraftCost(drafts: number): 1 | 3 {
  return drafts > 1 ? WORKSPACE_TRIAL_PLAN_COST : 1;
}
export const ENGAGE_TRIAL_AI_REPLY_LIMIT = WORKSPACE_TRIAL_AI_CREDIT_LIMIT;

export const trialAiLimitNotice = {
  code: "TRIAL_AI_CREDITS_EXHAUSTED",
  error: "You’ve used your trial AI credits. Subscribe to continue using AI, or keep editing and reviewing your work until your trial ends.",
  requiresUpgrade: true,
};

export function trialAiCreditNotice(remaining: number) {
  return remaining > 0
    ? { ...trialAiLimitNotice, error: `You have ${remaining} trial AI ${remaining === 1 ? "credit" : "credits"} left. Choose a smaller generation or subscribe for more AI.` }
    : trialAiLimitNotice;
}

export const trialPaidAiNotice = {
  code: "TRIAL_AI_FEATURE_PAID_ONLY",
  error: "Subscribe to use this AI feature. You can keep working in your workspace until your trial ends.",
  requiresUpgrade: true,
};

export const trialBulkGenerationNotice = {
  ...trialPaidAiNotice,
  error: `Trial content plans include up to ${WORKSPACE_TRIAL_MAX_DRAFTS} drafts. Choose a smaller schedule or subscribe for larger batches.`,
};

export type ContentWorkspaceBillingCycle = "MONTHLY" | "ANNUAL";

export interface ContentWorkspaceEntitlements {
  /**
   * Maximum number of active marketing workspaces the account can have.
   */
  activeWorkspaces: number;

  /**
   * Maximum number of collaborators across the account.
   *
   * The workspace owner/manager is not counted as a collaborator.
   */
  collaborators: number;

  /**
   * Total storage allowance in bytes.
   */
  storageBytes: number;

  /**
   * Maximum AI content generations during one billing cycle.
   */
  aiGenerations: number;

  /**
   * Maximum AI regenerations during one monthly cycle. Regenerations also count toward the shared generation allowance.
   */
  aiRegenerations: number;
}

export type ContentWorkspaceFeature =
  | "advancedAnalytics" | "performanceRecommendations" | "socialInbox"
  | "leadManagement" | "advancedTeamPermissions" | "aiInboxReplies"
  | "aiAutoReplies" | "prioritySupport" | "randyStudio";

export const CONTENT_WORKSPACE_FEATURES: Record<ContentWorkspaceFeature, { name: string; minimumPlan: ContentWorkspacePlan }> = {
  randyStudio: { name: "Randy in AI Studio", minimumPlan: "GROWTH" },
  advancedAnalytics: { name: "Advanced analytics", minimumPlan: "STUDIO" },
  performanceRecommendations: { name: "AI performance recommendations / performance-informed planning", minimumPlan: "STUDIO" },
  socialInbox: { name: "Social Inbox", minimumPlan: "STUDIO" },
  leadManagement: { name: "Lead management", minimumPlan: "STUDIO" },
  advancedTeamPermissions: { name: "Advanced team permissions", minimumPlan: "STUDIO" },
  aiInboxReplies: { name: "AI inbox reply drafting", minimumPlan: "STUDIO" },
  aiAutoReplies: { name: "AI automatic inbox replies (opt-in)", minimumPlan: "UNLIMITED" },
  prioritySupport: { name: "Priority support", minimumPlan: "UNLIMITED" },
};

export function planIncludesWorkspaceFeature(plan: ContentWorkspacePlan | null, feature: ContentWorkspaceFeature): boolean {
  if (plan === "ENGAGE") return ["socialInbox", "leadManagement", "advancedTeamPermissions", "aiInboxReplies", "aiAutoReplies"].includes(feature);
  return !!plan && CONTENT_WORKSPACE_PLAN_ORDER.indexOf(plan) >= CONTENT_WORKSPACE_PLAN_ORDER.indexOf(CONTENT_WORKSPACE_FEATURES[feature].minimumPlan);
}

export function workspaceFeatureUpgradeMessage(feature: ContentWorkspaceFeature): string {
  const config = CONTENT_WORKSPACE_FEATURES[feature];
  return `Upgrade to ${CONTENT_WORKSPACE_PLANS[config.minimumPlan].name} to use ${config.name}. Your existing data is preserved.`;
}

export function getContentWorkspaceFeatureList(plan: ContentWorkspacePlan): string[] {
  if (plan === "ENGAGE") return ["Conversations", "Leads", "Facebook, Instagram & WhatsApp", "Business knowledge", "3 users including you", "1,000 AI replies per month"];
  return ["Content planning & calendar", "AI content generation", "Client approvals", "Social publishing", "Basic analytics",
    ...Object.entries(CONTENT_WORKSPACE_FEATURES).filter(([feature]) => planIncludesWorkspaceFeature(plan, feature as ContentWorkspaceFeature)).map(([, config]) => config.name)];
}

export interface ContentWorkspacePlanConfig
  extends ContentWorkspaceEntitlements {
  name: string;
  priceNgnMonthly: number;
  priceNgnAnnual: number;
  planCodeEnv: {
    MONTHLY: string;
    ANNUAL: string;
  };
}

/**
 * Storage is expressed in decimal GB for customer-facing plan
 * allowances:
 *
 * 5 GB  = 5,000,000,000 bytes
 * 50 GB = 50,000,000,000 bytes
 *
 * Using bytes internally gives us accurate enforcement against
 * actual uploaded media rather than relying on rounded GB values.
 */
export const STORAGE_GB = {
  ENGAGE: 1,
  CREATOR: 5,
  GROWTH: 20,
  STUDIO: 50,
  UNLIMITED: 200,
} as const;

const GB = 1_000_000_000;

export const CONTENT_WORKSPACE_PLANS: Record<
  ContentWorkspacePlan,
  ContentWorkspacePlanConfig
> = {
  ENGAGE: {
    name: "Showwork Engage", priceNgnMonthly: 14_900, priceNgnAnnual: 149_000,
    activeWorkspaces: 1, collaborators: 2, storageBytes: GB,
    aiGenerations: 1_000, aiRegenerations: 0,
    planCodeEnv: { MONTHLY: "PAYSTACK_ENGAGE_MONTHLY_PLAN_CODE", ANNUAL: "PAYSTACK_ENGAGE_ANNUAL_PLAN_CODE" },
  },
  CREATOR: {
    name: "Creator",

    priceNgnMonthly: 4_900,
    priceNgnAnnual: 55_860,

    activeWorkspaces: 5,
    collaborators: 3,
    storageBytes: STORAGE_GB.CREATOR * GB,
    aiGenerations: 100,
    aiRegenerations: 100,

    planCodeEnv: {
      MONTHLY: "PAYSTACK_CONTENT_WORKSPACE_CREATOR_MONTHLY_PLAN_CODE",
      ANNUAL: "PAYSTACK_CONTENT_WORKSPACE_CREATOR_ANNUAL_PLAN_CODE",
    },
  },

  GROWTH: {
    name: "Growth",
    priceNgnMonthly: 12_900,
    priceNgnAnnual: 147_060,
    activeWorkspaces: 10,
    collaborators: 5,
    storageBytes: STORAGE_GB.GROWTH * GB,
    aiGenerations: 250,
    aiRegenerations: 250,
    planCodeEnv: {
      MONTHLY: "PAYSTACK_CONTENT_WORKSPACE_GROWTH_MONTHLY_PLAN_CODE",
      ANNUAL: "PAYSTACK_CONTENT_WORKSPACE_GROWTH_ANNUAL_PLAN_CODE",
    },
  },
  STUDIO: {
    name: "Studio",

    priceNgnMonthly: 29_900,
    priceNgnAnnual: 340_860,

    activeWorkspaces: 15,
    collaborators: 15,
    storageBytes: STORAGE_GB.STUDIO * GB,
    aiGenerations: 500,
    aiRegenerations: 500,

    planCodeEnv: {
      MONTHLY: "PAYSTACK_CONTENT_WORKSPACE_STUDIO_MONTHLY_PLAN_CODE",
      ANNUAL: "PAYSTACK_CONTENT_WORKSPACE_STUDIO_ANNUAL_PLAN_CODE",
    },
  },
  UNLIMITED: {
    name: "Agency",
    priceNgnMonthly: 59_900,
    priceNgnAnnual: 682_860,
    // Finite sentinel preserves numeric limits through JSON serialization.
    activeWorkspaces: Number.MAX_SAFE_INTEGER,
    collaborators: Number.MAX_SAFE_INTEGER,
    storageBytes: STORAGE_GB.UNLIMITED * GB,
    aiGenerations: 2_000,
    aiRegenerations: 2_000,
    planCodeEnv: {
      MONTHLY: "PAYSTACK_CONTENT_WORKSPACE_UNLIMITED_MONTHLY_PLAN_CODE",
      ANNUAL: "PAYSTACK_CONTENT_WORKSPACE_UNLIMITED_ANNUAL_PLAN_CODE",
    },
  },
};

export function formatWorkspaceLimit(limit: number): string {
  return limit === Number.MAX_SAFE_INTEGER ? "Unlimited" : String(limit);
}

export const CONTENT_WORKSPACE_PLAN_ORDER: ContentWorkspacePlan[] = [
  "CREATOR",
  "GROWTH",
  "STUDIO",
  "UNLIMITED",
];

export const CONTENT_WORKSPACE_PLAN_DISPLAY_NAME: Record<
  ContentWorkspacePlan,
  string
> = {
  ENGAGE: "Showwork Engage",
  CREATOR: "Creator",
  GROWTH: "Growth",
  STUDIO: "Studio",
  UNLIMITED: "Agency",
};

/**
 * The Marketing Workspace trial is intentionally short.
 *
 * No payment method is required to start the trial.
 */
export const CONTENT_WORKSPACE_TRIAL_DAYS = 3;

/**
 * Returns the configured entitlements for a plan.
 */
export function getContentWorkspaceEntitlements(
  plan: ContentWorkspacePlan
): ContentWorkspaceEntitlements {
  const config = CONTENT_WORKSPACE_PLANS[plan];

  return {
    activeWorkspaces: config.activeWorkspaces,
    collaborators: config.collaborators,
    storageBytes: config.storageBytes,
    aiGenerations: config.aiGenerations,
    aiRegenerations: config.aiRegenerations,
  };
}

/**
 * Returns the monthly price for a plan.
 */
export function getContentWorkspaceMonthlyPrice(
  plan: ContentWorkspacePlan
): number {
  return CONTENT_WORKSPACE_PLANS[plan].priceNgnMonthly;
}

/**
 * Returns the annual price for a plan.
 */
export function getContentWorkspaceAnnualPrice(
  plan: ContentWorkspacePlan
): number {
  return CONTENT_WORKSPACE_PLANS[plan].priceNgnAnnual;
}

/**
 * Returns the Paystack plan-code environment variable name.
 *
 * The actual environment variable is intentionally resolved only when
 * checkout is started, so missing billing configuration cannot break
 * unrelated application code.
 */
export function getContentWorkspacePlanCodeEnv(
  plan: ContentWorkspacePlan,
  cycle: ContentWorkspaceBillingCycle
): string {
  return CONTENT_WORKSPACE_PLANS[plan].planCodeEnv[cycle];
}

/**
 * Returns the Paystack plan code configured for a plan/cycle.
 */
export function getContentWorkspacePlanCode(
  plan: ContentWorkspacePlan,
  cycle: ContentWorkspaceBillingCycle
): string {
  const envVar = getContentWorkspacePlanCodeEnv(plan, cycle);
  const planCode = process.env[envVar];

  if (!planCode) {
    throw new Error(`Missing environment variable ${envVar}`);
  }

  return planCode;
}

/**
 * Converts a Paystack plan code back into the Marketing Workspace plan
 * and billing cycle.
 *
 * Useful for webhook processing.
 */
export function contentWorkspacePlanFromPaystackPlanCode(
  planCode: string
): {
  plan: ContentWorkspacePlan;
  cycle: ContentWorkspaceBillingCycle;
} | null {
  for (const plan of Object.keys(CONTENT_WORKSPACE_PLANS) as ContentWorkspacePlan[]) {
    const config = CONTENT_WORKSPACE_PLANS[plan];

    if ([process.env[config.planCodeEnv.MONTHLY], process.env[`${config.planCodeEnv.MONTHLY}_LEGACY`]].includes(planCode)) {
      return {
        plan,
        cycle: "MONTHLY",
      };
    }

    if ([process.env[config.planCodeEnv.ANNUAL], process.env[`${config.planCodeEnv.ANNUAL}_LEGACY`]].includes(planCode)) {
      return {
        plan,
        cycle: "ANNUAL",
      };
    }
  }

  return null;
}

/**
 * Returns the next available paid plan.
 *
 * Creator -> Studio -> Agency
 * Agency -> null
 */
export function getNextContentWorkspacePlan(
  plan: ContentWorkspacePlan
): ContentWorkspacePlan | null {
  if (plan === "ENGAGE") return "STUDIO";
  const index = CONTENT_WORKSPACE_PLAN_ORDER.indexOf(plan);

  if (index === -1 || index === CONTENT_WORKSPACE_PLAN_ORDER.length - 1) {
    return null;
  }

  return CONTENT_WORKSPACE_PLAN_ORDER[index + 1];
}

/**
 * Returns whether a plan is higher than another plan.
 */
export function isHigherContentWorkspacePlan(
  candidate: ContentWorkspacePlan,
  current: ContentWorkspacePlan
): boolean {
  if (candidate === "ENGAGE") return false;
  if (current === "ENGAGE") return true;
  return (
    CONTENT_WORKSPACE_PLAN_ORDER.indexOf(candidate) >
    CONTENT_WORKSPACE_PLAN_ORDER.indexOf(current)
  );
}