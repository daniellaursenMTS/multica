import { readFile } from "node:fs/promises";
import path from "node:path";
import type { NextRequest } from "next/server";
import { authHeaders, authSeen } from "../../diamond-views/forward-auth";

/**
 * Serves the agent overview the «Agents → Overview» page shows: overview.svg (the tree),
 * network.svg (the same as a network) and overview.json.
 *
 * Generated outside Multica (matas-ai-automation/diamond/render_agents.py) into the subfolder
 * agents/ of the read-only DIAMOND_VIEWS_DIR, which /diamond-views cannot reach. Unlike the
 * diamonds, the overview is for workspace members only, readers (role viewer) included out: the
 * request is checked against the API's GET /api/workspaces/{id} for the workspace the overview
 * was drawn for, which refuses non-members and readers like every other route.
 */
export const dynamic = "force-dynamic";

const FILE = /^(overview\.(svg|json)|network\.svg)$/;

type Access = "ok" | "signed-out" | "refused";

async function access(req: NextRequest, workspaceId: string): Promise<Access> {
  const api = process.env.REMOTE_API_URL;
  const headers = authHeaders(req);
  if (!api || !Object.keys(headers).length) return "signed-out";
  try {
    const res = await fetch(`${api}/api/workspaces/${encodeURIComponent(workspaceId)}`, { headers, cache: "no-store" });
    if (res.ok) return "ok";
    return res.status === 401 ? "signed-out" : "refused";
  } catch (error) {
    console.error("agent-views: access check failed:", error instanceof Error ? error.message.slice(0, 200) : "unknown error");
    return "refused";
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!FILE.test(file)) return new Response("Not found", { status: 404 });

  const dir = path.join(process.env.DIAMOND_VIEWS_DIR ?? "/data/diamond-views", "agents");
  let workspaceId: unknown;
  let body: Buffer;
  try {
    workspaceId = JSON.parse(await readFile(path.join(dir, "overview.json"), "utf8")).workspace_id;
    body = await readFile(path.join(dir, file));
  } catch {
    return new Response("Not generated yet. Run diamond/render_agents.py --write.", { status: 404 });
  }
  if (typeof workspaceId !== "string" || !workspaceId) return new Response("The overview names no workspace.", { status: 404 });

  const seen = await access(req, workspaceId);
  if (seen === "signed-out") return new Response("Sign in to Multica to see the agent overview.", { status: 401, headers: { "x-auth-seen": authSeen(req) } });
  if (seen === "refused") return new Response("Kun for medlemmer af workspacet.", { status: 403 });
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": file.endsWith(".svg") ? "image/svg+xml; charset=utf-8" : "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
