// @vitest-environment node
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "./route";

const call = (file: string, headers: Record<string, string> = { cookie: "multica_auth=session-1" }) =>
  GET(new NextRequest(`http://localhost/agent-views/${file}`, { headers }), { params: Promise.resolve({ file }) });

describe("/agent-views", () => {
  let api: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const dir = mkdtempSync(path.join(tmpdir(), "agent-views-"));
    mkdirSync(path.join(dir, "agents"));
    writeFileSync(path.join(dir, "agents", "overview.json"), JSON.stringify({ workspace_id: "ws-1", agents: [] }));
    writeFileSync(path.join(dir, "agents", "overview.svg"), "<svg></svg>");
    writeFileSync(path.join(dir, "agents", "network.svg"), "<svg>network</svg>");
    writeFileSync(path.join(dir, "portfolio.json"), "{}");
    vi.stubEnv("DIAMOND_VIEWS_DIR", dir);
    vi.stubEnv("REMOTE_API_URL", "http://api");
    api = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", api);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("serves the drawing to a member, checked against the overview's workspace", async () => {
    const res = await call("overview.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("image/svg+xml");
    expect(await res.text()).toBe("<svg></svg>");
    expect(api).toHaveBeenCalledWith("http://api/api/workspaces/ws-1", expect.objectContaining({ headers: { cookie: "multica_auth=session-1" } }));
  });

  it("serves the network the same way, to members only", async () => {
    const res = await call("network.svg");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<svg>network</svg>");
    api.mockResolvedValue(new Response("readers use the project portal", { status: 403 }));
    expect((await call("network.svg")).status).toBe(403);
    expect((await call("network.svg", {})).status).toBe(401);
  });

  it("refuses a reader or a non-member with 403", async () => {
    api.mockResolvedValue(new Response("readers use the project portal", { status: 403 }));
    expect((await call("overview.json")).status).toBe(403);
    api.mockResolvedValue(new Response("not found", { status: 404 }));
    expect((await call("overview.json")).status).toBe(403);
  });

  it("asks to sign in without a session", async () => {
    expect((await call("overview.svg", {})).status).toBe(401);
    expect(api).not.toHaveBeenCalled();
  });

  it("serves nothing but the overview", async () => {
    expect((await call("portfolio.json")).status).toBe(404);
    expect((await call("network.json")).status).toBe(404);
    expect((await call("..%2Fportfolio.json")).status).toBe(404);
  });
});
