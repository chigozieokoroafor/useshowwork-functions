import type { Configuration } from "./automation";

export function automationStatus(
  config: Configuration,
  channels: {
    id: string;
    ai: boolean;
    available: boolean;
    syncFailedAt?: unknown;
    previewFailures: number;
  }[],
  enabled: boolean,
) {
  if (config.paused) return "Paused";
  const requested = channels.filter((c) => {
    const profile = config.accounts[c.id] ?? config.workspace;
    return (
      (profile.mode !== "Manual" && profile.scope !== "Selected posts") ||
      Object.entries(config.posts).some(
        ([id, p]) => id.startsWith(c.id + ":") && p.mode !== "Manual",
      )
    );
  });
  if (!requested.length)
    return config.workspace.mode === "Manual" &&
      ![...Object.values(config.accounts), ...Object.values(config.posts)].some(
        (p) => p.mode !== "Manual",
      )
      ? "Paused"
      : "Requires Attention";
  return !enabled ||
    requested.some(
      (c) => !c.ai || !c.available || c.syncFailedAt || c.previewFailures,
    )
    ? "Requires Attention"
    : "Active";
}

export function deliveryStatus(
  row: { state: string; status: string; requiresReview: boolean },
  sending = false,
) {
  if (sending || row.state === "SENDING") return "Pending";
  if (row.state === "FAILED") return "Failed";
  if (row.state === "UNKNOWN") return "Requires Review";
  if (row.state === "SENT" || row.status === "Replied") return "Sent";
  return row.requiresReview && row.status !== "Resolved"
    ? "Requires Review"
    : null;
}

export class ReplyRejected extends Error {}
