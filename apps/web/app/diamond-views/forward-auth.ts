import type { NextRequest } from "next/server";

/**
 * The sign-in to forward to the API when a route outside the app checks who is asking
 * (the diamond and agent views). The web app signs in with the session cookie or, in token
 * mode, a bearer token; either is forwarded. Only the auth cookie is: other cookies on
 * localhost (dev tools, other apps) can hold characters that fetch refuses in a header, which
 * made every check fail before it was sent.
 */
export function authHeaders(req: NextRequest): Record<string, string> {
  const session = req.cookies.get("multica_auth")?.value;
  const authorization = req.headers.get("authorization");
  const headers: Record<string, string> = {};
  if (session) headers.cookie = `multica_auth=${session}`;
  if (authorization?.startsWith("Bearer ")) headers.authorization = authorization;
  return headers;
}

// What the auth check saw, for the 401 response: header and cookie names only, never values.
export function authSeen(req: NextRequest): string {
  const names = req.cookies.getAll().map((c) => c.name).sort().join(",") || "-";
  return `cookie-header=${req.headers.get("cookie") ? 1 : 0}; bearer=${req.headers.get("authorization")?.startsWith("Bearer ") ? 1 : 0}; cookies=${names}`;
}
