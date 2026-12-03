import { readFile } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import { authHeaders, authSeen } from "../forward-auth";

/**
 * Serves the diamond diagrams the Diamonds page shows.
 *
 * They are generated outside Multica (matas-ai-automation/diamond/render_views.py,
 * built with the same diagram-design rules as the project presentation) into a folder
 * mounted read-only at DIAMOND_VIEWS_DIR. Reading at request time — not from `public/` —
 * is what lets them refresh without rebuilding this image.
 *
 * The files name real people and their roles, so every request must belong to a
 * signed-in Multica user: the session cookie is checked against the API's `/api/me`.
 */
export const dynamic = "force-dynamic";

const FILE = /^[a-z0-9-]+\.(svg|json)$/;

async function signedIn(req: NextRequest): Promise<boolean> {
  const api = process.env.REMOTE_API_URL;
  const headers = authHeaders(req);
  if (!api || !Object.keys(headers).length) return false;
  try {
    const res = await fetch(`${api}/api/me`, { headers, cache: "no-store" });
    return res.ok;
  } catch (error) {
    console.error("diamond-views: auth check failed:", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
    return false;
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!FILE.test(file)) return new Response("Not found", { status: 404 });
  if (!(await signedIn(req))) return new Response("Sign in to Multica to see the diamonds.", { status: 401, headers: { "x-auth-seen": authSeen(req) } });

  const dir = process.env.DIAMOND_VIEWS_DIR ?? "/data/diamond-views";
  try {
    const body = await readFile(path.join(dir, file));
    return new Response(body, {
      headers: {
        "content-type": file.endsWith(".svg") ? "image/svg+xml; charset=utf-8" : "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Not generated yet. Run diamond_status.py --write.", { status: 404 });
  }
}
