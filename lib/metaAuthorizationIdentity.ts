import { createHash } from "node:crypto";

export type MetaAuthorizationIdentity = { appId: string; subjectId: string; authorizedAt: number };

export function metaSubjectKey(appId: string, subjectId: string) {
  return createHash("sha256").update(JSON.stringify([appId, subjectId])).digest("hex");
}
