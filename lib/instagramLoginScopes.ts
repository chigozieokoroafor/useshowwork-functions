export const INSTAGRAM_LOGIN_SCOPES = [
  "instagram_business_basic",
  "instagram_business_content_publish",
  "instagram_business_manage_messages",
  "instagram_business_manage_insights",
] as const;

export const instagramLoginScopeMarker = INSTAGRAM_LOGIN_SCOPES[0];

export function usesInstagramLogin(connection: { platform: string; tokenScopes?: string | null }) {
  return connection.platform === "INSTAGRAM" && hasInstagramScope(connection.tokenScopes, instagramLoginScopeMarker);
}

export function hasInstagramScope(scopes: string | null | undefined, scope: string) {
  return (scopes ?? "").split(/[\s,]+/).includes(scope);
}

export function instagramGraphOrigin(direct = false) {
  return direct ? "https://graph.instagram.com" : "https://graph.facebook.com";
}
