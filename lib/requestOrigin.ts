import { NextRequest } from "next/server";

function firstHeaderValue(value: string | null) {
  return value?.split(",", 1)[0]?.trim() || null;
}

/**
 * Checks a browser Origin header against the public address of a request.
 * Nginx supplies the forwarded values when it terminates HTTPS before Next.js.
 */
export function isSameRequestOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return false;

  const protocol = firstHeaderValue(request.headers.get("x-forwarded-proto"))
    ?? request.nextUrl.protocol.replace(/:$/, "");
  const host = firstHeaderValue(request.headers.get("x-forwarded-host"))
    ?? request.headers.get("host")
    ?? request.nextUrl.host;

  try {
    return new URL(origin).origin === new URL(`${protocol}://${host}`).origin;
  } catch {
    return false;
  }
}
