import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@multica/core/paths", () => ({
  useCurrentWorkspace: () => ({ id: "ws-1", slug: "matas" }),
  useWorkspacePaths: () => ({ agentDetail: (id: string) => `/matas/agents/${id}` }),
}));
vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => <a href={href} className={className}>{children}</a>,
}));
vi.mock("@multica/core/api", () => ({ api: {} }));
vi.mock("@multica/core/auth", () => ({ useAuthStore: () => null }));
vi.mock("@multica/core/workspace/queries", () => ({}));
vi.mock("@multica/views/runtimes", () => ({ estimateCost: () => 0 }));

import { AgentOverview, type OverviewData } from "./overview";

const DATA: OverviewData = {
  as_of: "2026-12-03T12:00:00+01:00",
  workspace_id: "ws-1",
  days: 30,
  groups: [{ key: "intake", label: "INTAKE OG BYGNING" }, { key: "none", label: "INGEN INSTRUKTION" }],
  agents: [
    { id: "a1", name: "Orchestrator", group: "intake", purpose: "Decides what happens", model: "gpt-6", runtime: "Codex",
      private: true, max_concurrent_tasks: 6, has_instructions: true, runs_30d: 165,
      autopilots: [{ title: "Godmorgen", when: "hverdage 06.15", status: "active" }] },
    { id: "a2", name: "Builder", group: "intake", purpose: "Kodeagent", model: "gpt-5", runtime: "Codex",
      private: false, max_concurrent_tasks: 2, has_instructions: true, runs_30d: 84, autopilots: [] },
    { id: "a3", name: "Mikala", group: "none", purpose: null, model: "gpt-5", runtime: "Codex",
      private: false, max_concurrent_tasks: 6, has_instructions: false, runs_30d: 0, autopilots: [] },
  ],
  edges: [
    { from: "Orchestrator", to: "Builder", instruction: true, label: "byggeopgave", actual: 14, sources: ["fil", "live"] },
    { from: "Orchestrator", to: "Mikala", instruction: true, label: "research", actual: 0, sources: ["live"] },
    { from: "Builder", to: "Mikala", instruction: false, label: null, actual: 2, sources: [] },
  ],
};
const SVG = '<svg viewBox="0 0 1280 3124" width="1280" height="3124"><g data-agent="Orchestrator" data-state="updated"></g></svg>';
const NETWORK = '<svg viewBox="0 0 2376 1536" width="2376" height="1536"><path data-edge="used"/></svg>';

describe("Agents → Overview", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url === "/agent-views/overview.svg") return new Response(SVG);
      if (url === "/agent-views/network.svg") return new Response(NETWORK);
      if (url === "/agent-views/overview.json") return new Response(JSON.stringify(DATA));
      return new Response("Not found", { status: 404 });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the drawing from /agent-views fitted to the width, so a small screen sees all of it", async () => {
    render(<AgentOverview />);
    const drawing = await screen.findByTestId("agent-overview-drawing");
    expect(drawing.querySelector('svg [data-agent="Orchestrator"]')).not.toBeNull();
    const inner = drawing.firstElementChild as HTMLElement;
    expect(inner.dataset.zoom).toBe("fit");
    expect(inner.style.width).toBe("100%");
    expect(inner.className).toContain("[&_svg]:w-full");
    expect(inner.className).toContain("[&_svg]:h-auto");
  });

  it("zooms to full size and back, scrolling when it is wider than the screen", async () => {
    render(<AgentOverview />);
    const drawing = await screen.findByTestId("agent-overview-drawing");
    const inner = drawing.firstElementChild as HTMLElement;
    expect(drawing.className).toContain("overflow-auto");
    fireEvent.click(screen.getByRole("button", { name: "100 %" }));
    expect(inner.style.width).toBe("1280px");
    fireEvent.click(screen.getByRole("button", { name: "Zoom ind" }));
    expect(inner.style.width).toBe("1920px");
    fireEvent.click(screen.getByRole("button", { name: "Zoom ud" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom ud" }));
    expect(inner.style.width).toBe("960px");
    expect(screen.getByText("75 %")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Tilpas til bredden" }));
    expect(inner.style.width).toBe("100%");
    expect(screen.getByText("Tilpasset")).toBeTruthy();
  });

  it("opens on the tree and switches to the network and back, each fitted to the width", async () => {
    render(<AgentOverview />);
    const tree = screen.getByRole("button", { name: "Træ" });
    const network = screen.getByRole("button", { name: "Netværk" });
    expect(tree.getAttribute("aria-pressed")).toBe("true");
    let drawing = await screen.findByTestId("agent-overview-drawing");
    expect(drawing.querySelector('[data-state="updated"]')).not.toBeNull();
    expect(screen.getByRole("list", { name: "Forklaring af kortene" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "100 %" }));
    fireEvent.click(network);
    expect(network.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(screen.getByTestId("agent-overview-drawing").querySelector('[data-edge="used"]')).not.toBeNull());
    drawing = screen.getByTestId("agent-overview-drawing");
    expect((drawing.firstElementChild as HTMLElement).dataset.zoom).toBe("fit");
    expect(screen.getByRole("list", { name: "Forklaring af linjetyperne" })).toBeTruthy();
    expect(vi.mocked(fetch).mock.calls.map((c) => c[0])).toContain("/agent-views/network.svg");

    fireEvent.click(tree);
    await waitFor(() => expect(screen.getByTestId("agent-overview-drawing").querySelector('[data-state="updated"]')).not.toBeNull());
  });

  it("explains the network's line types when it shows the network", async () => {
    render(<AgentOverview />);
    fireEvent.click(screen.getByRole("button", { name: "Netværk" }));
    const legend = screen.getByRole("list", { name: "Forklaring af linjetyperne" });
    expect(within(legend).getByText(/Står i instruktionen, men er ikke brugt i 30 dage/)).toBeTruthy();
    expect(within(legend).getByText(/brugt, men står ikke i instruktionen/i)).toBeTruthy();
    expect(within(legend).getByText(/autopilot/i)).toBeTruthy();
  });

  it("lists every agent with purpose, model, runtime, privacy, concurrency, autopilots and runs", async () => {
    render(<AgentOverview />);
    const row = (await screen.findByRole("link", { name: "Orchestrator" })).closest("tr")!;
    expect(row.textContent).toContain("Decides what happens");
    expect(row.textContent).toContain("gpt-6");
    expect(row.textContent).toContain("Codex");
    expect(row.textContent).toContain("Ja");
    expect(row.textContent).toContain("Godmorgen");
    expect(row.textContent).toContain("hverdage 06.15");
    expect(row.textContent).toContain("165");
    expect(screen.getByRole("link", { name: "Orchestrator" }).getAttribute("href")).toBe("/matas/agents/a1");
    expect(screen.getByRole("link", { name: "Mikala" }).closest("tr")!.textContent).toContain("ingen instruktion");
  });

  it("names where the instructions and reality part", async () => {
    render(<AgentOverview />);
    const unused = await screen.findByRole("region", { name: /ikke brugt i 30 dage/ });
    expect(unused.textContent).toContain("Orchestrator → Mikala · research");
    const unlisted = screen.getByRole("region", { name: /Brugt, men ikke i instruktionen/ });
    expect(unlisted.textContent).toContain("Builder → Mikala · 2×");
    expect(unlisted.textContent).not.toContain("Builder → Orchestrator");
  });

  it("says so when the overview is not generated yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not generated yet. Run diamond/render_agents.py --write.", { status: 404 })));
    render(<AgentOverview />);
    await waitFor(() => expect(screen.getAllByText(/Not generated yet/).length).toBeGreaterThan(0));
  });
});
