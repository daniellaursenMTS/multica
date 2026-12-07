import { Suspense, type ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  search: "",
  loading: false,
  rows: [] as Array<Record<string, unknown>>,
  replace: vi.fn(),
  push: vi.fn(),
  detail: vi.fn(),
  sync: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: state.replace, push: state.push }),
  useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@multica/core/paths", () => ({
  useWorkspacePaths: () => ({ projects: () => "/acme/projects", projectDetail: (id: string) => `/acme/projects/${id}` }),
}));
vi.mock("@multica/views/navigation", () => ({
  AppLink: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@multica/views/projects/components", () => ({
  ProjectDetailSkeleton: () => <div data-testid="skeleton" />,
  ProjectDetail: (props: { projectId: string; defaultTab?: string; badge?: ReactNode; extraTabs?: Array<{ value: string; content: ReactNode }> }) => {
    state.detail(props);
    return <div data-testid="project-detail">{props.badge}</div>;
  },
}));
vi.mock("../../../../../platform/use-issue-view-url-sync", () => ({ useIssueViewUrlSync: state.sync }));
vi.mock("../_portfolio/portfolio", () => ({
  usePortfolio: () => ({
    find: (id: string) => state.rows.find((r) => r.id === id || r.multica_project === id) ?? null,
    project: () => null,
    loading: state.loading,
    agents: [],
    agentName: () => "agent",
    chatAgentId: null,
    index: null,
    rows: state.rows,
    viewsKey: "1",
    me: null,
  }),
  OverviewTab: () => <p>oversigt</p>,
  DiamondTab: () => <p>diamant</p>,
}));
vi.mock("../_portfolio/project-context", () => ({
  ContextTab: () => <p>kontekst</p>,
  contextAge: () => ({ stale: false }),
  parseContext: () => null,
}));
vi.mock("../_portfolio/decision-log", () => ({ DecisionsTab: () => <p>beslutninger</p> }));

import Page from "./page";

async function renderPage(id: string) {
  const params = Promise.resolve({ id });
  await act(async () => {
    render(<Suspense fallback={null}><Page params={params} /></Suspense>);
    await params;
  });
}

const lastDetail = () => state.detail.mock.calls.at(-1)?.[0] as { projectId: string; defaultTab?: string; extraTabs: Array<{ value: string }> };

beforeEach(() => {
  state.search = "";
  state.loading = false;
  state.rows = [];
  state.replace.mockReset();
  state.detail.mockReset();
  state.sync.mockReset();
});

describe("project page", () => {
  it("puts our tabs beside upstream's for a project with a diamond, opening on Oversigt", async () => {
    state.rows = [{ id: "p-1", multica_project: "p-1", hub: "hub-1", number: "1004-2", source: "multica" }];
    await renderPage("p-1");

    expect(lastDetail().projectId).toBe("p-1");
    expect(lastDetail().defaultTab).toBe("portfolio");
    expect(lastDetail().extraTabs.map((t) => t.value)).toEqual(["portfolio", "diamond", "context", "decisions"]);
    expect(screen.getByText("1004-2")).toBeInTheDocument();
    expect(state.sync).toHaveBeenCalledWith({ scope_type: "project", scope_id: "p-1" });
  });

  it("leaves out Diamant for a project without a diamond", async () => {
    state.rows = [{ id: "p-1", multica_project: "p-1", source: "multica" }];
    await renderPage("p-1");

    expect(lastDetail().extraTabs.map((t) => t.value)).toEqual(["portfolio", "context", "decisions"]);
  });

  it("shows upstream's page as is for a project outside the portfolio", async () => {
    await renderPage("p-9");

    expect(lastDetail().projectId).toBe("p-9");
    expect(lastDetail().defaultTab).toBeUndefined();
    expect(lastDetail().extraTabs).toEqual([]);
  });

  it("waits for the portfolio before choosing a page", async () => {
    state.loading = true;
    await renderPage("p-1");

    expect(screen.getByTestId("skeleton")).toBeInTheDocument();
    expect(state.detail).not.toHaveBeenCalled();
  });

  it.each([
    ["overview", "portfolio"],
    ["kanban", "issues"],
    ["diamond", "diamond"],
    ["context", "context"],
    ["decisions", "decisions"],
  ])("forwards the old ?view=%s to ?tab=%s before the saved views read ?view=", async (view, tab) => {
    state.search = `view=${view}&x=1`;
    state.rows = [{ id: "p-1", multica_project: "p-1", source: "multica" }];
    await renderPage("p-1");

    expect(state.replace).toHaveBeenCalledWith(`?x=1&tab=${tab}`);
    expect(state.sync).not.toHaveBeenCalled();
    expect(state.detail).not.toHaveBeenCalled();
  });

  it("leaves a saved view's ?view= alone", async () => {
    state.search = "view=0b6f2c1e-view";
    state.rows = [{ id: "p-1", multica_project: "p-1", source: "multica" }];
    await renderPage("p-1");

    expect(state.replace).not.toHaveBeenCalled();
    expect(state.sync).toHaveBeenCalled();
  });

  it("shows only our tabs for a ClickUp project not moved yet", async () => {
    state.rows = [{ id: "cu-1", multica_project: null, hub: "hub-1", name: "Fra ClickUp", source: "clickup" }];
    state.search = "tab=diamond";
    await renderPage("cu-1");

    expect(state.detail).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Fra ClickUp" })).toBeInTheDocument();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Oversigt", "◇Diamant"]);
    expect(screen.getByText("diamant")).toBeInTheDocument();
  });
});
