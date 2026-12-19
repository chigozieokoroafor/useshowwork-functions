type ChannelReturnPath = "/login" | `/dashboard/calendars/${string}`;

export function redirectWithinChannelFlow(path: ChannelReturnPath, status = 307) {
  return new Response(null, {
    status,
    headers: { Location: path, "Cache-Control": "no-store" },
  });
}

// Selection cookies and the creator session are host-only. Keep the browser
// on the verified callback host, even when the configured app URL differs.
export function channelReturnOrigin(request: Request, fallback: string) {
  const host = request.headers?.get("host")?.toLowerCase();
  return host === "useshowwork.com" || host === "www.useshowwork.com"
    ? `https://${host}` : fallback;
}
