import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Agent, MemberRole, MemberWithUser } from "@multica/core/types";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { NavigationProvider, type NavigationAdapter } from "../../navigation";
import { renderWithI18n } from "../../test/i18n";
import { AgentOverviewLink, CapexLink, IntakeShortcut, PeopleLink } from "./matas-links";

vi.mock("@multica/core/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@multica/core/paths")>();
  return {
    ...actual,
    useWorkspacePaths: () => actual.paths.workspace("acme"),
    useCurrentWorkspace: () => ({ id: "ws-1" }),
  };
});
vi.mock("@multica/core/auth", async (importOriginal) => {
  const state = { user: { id: "u1" } };
  return {
    ...(await importOriginal<typeof import("@multica/core/auth")>()),
    useAuthStore: Object.assign((selector: (s: typeof state) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});

const MRS = { id: "agent-intake", name: "Mrs.Intake", archived_at: null } as Agent;

function renderLinks(
  url: string,
  { agents = [], role = "admin" }: { agents?: Agent[]; role?: MemberRole } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(agentListOptions("ws-1").queryKey, agents);
  qc.setQueryData(memberListOptions("ws-1").queryKey, [{ user_id: "u1", role } as MemberWithUser]);
  const [pathname, search = ""] = url.split("?");
  const adapter: NavigationAdapter = {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    pathname: pathname!,
    searchParams: new URLSearchParams(search),
    hash: "",
    getShareableUrl: (path) => path,
  };
  return renderWithI18n(
    <QueryClientProvider client={qc}>
      <NavigationProvider value={adapter}>
        <IntakeShortcut />
        <CapexLink />
        <ul>
          <PeopleLink />
          <AgentOverviewLink />
        </ul>
      </NavigationProvider>
    </QueryClientProvider>,
  );
}

const link = (name: string) => screen.queryByRole("link", { name });

describe("IntakeShortcut", () => {
  it("links to the intake agent's chat when the agent exists", () => {
    renderLinks("/acme/issues", { agents: [MRS] });
    expect(link("Intake")).toHaveAttribute("href", "/acme/chat?agent=agent-intake");
  });

  it("hides in a workspace with no intake agent", () => {
    renderLinks("/acme/issues", { agents: [{ id: "other", name: "Web Researcher", archived_at: null } as Agent] });
    expect(link("Intake")).toBeNull();
  });

  it("ignores an archived intake agent", () => {
    renderLinks("/acme/issues", { agents: [{ ...MRS, archived_at: "2026-01-01T00:00:00Z" }] });
    expect(link("Intake")).toBeNull();
  });

  it("is shown to members too", () => {
    renderLinks("/acme/issues", { agents: [MRS], role: "member" });
    expect(link("Intake")).not.toBeNull();
  });

  it("is active only for its own agent on the chat route", () => {
    renderLinks("/acme/chat?agent=agent-intake", { agents: [MRS] });
    expect(link("Intake")).toHaveAttribute("data-active", "true");
  });

  it("stays inactive on a plain chat route", () => {
    renderLinks("/acme/chat", { agents: [MRS] });
    expect(link("Intake")).toHaveAttribute("data-active", "false");
  });
});

describe("admin pages", () => {
  it.each<MemberRole>(["owner", "admin"])("shows Capex and People to an %s", (role) => {
    renderLinks("/acme/issues", { role });
    expect(link("Capex")).toHaveAttribute("href", "/acme/capex");
    expect(link("People")).toHaveAttribute("href", "/acme/team");
  });

  it.each<MemberRole>(["member", "guest"])("hides Capex and People from a %s", (role) => {
    renderLinks("/acme/issues", { role });
    expect(link("Capex")).toBeNull();
    expect(link("People")).toBeNull();
  });

  it("lights People on its page", () => {
    renderLinks("/acme/team");
    expect(link("People")).toHaveAttribute("data-active", "true");
    expect(link("Capex")).toHaveAttribute("data-active", "false");
  });
});

describe("AgentOverviewLink", () => {
  it("is shown to every member and lights on its page", () => {
    renderLinks("/acme/agent-overview", { role: "member" });
    expect(link("Overview")).toHaveAttribute("href", "/acme/agent-overview");
    expect(link("Overview")).toHaveAttribute("data-active", "true");
  });
});
