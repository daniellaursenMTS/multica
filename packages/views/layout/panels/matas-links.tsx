"use client";

import { useQuery } from "@tanstack/react-query";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { useCurrentMember } from "@multica/core/permissions";
import { agentListOptions } from "@multica/core/workspace/queries";
import { useNavigation } from "../../navigation";
import { useT } from "../../i18n";
import { PanelLink, PanelList, isPathWithin } from "../panel-nav";
import { routeIconForPath } from "../route-icon-components";

// Matas' own pages in the Work and Team panels (MATA-425). They live here
// rather than inline so a merge from upstream touches only the lines in
// work-panel.tsx and team-panel.tsx that mount them.

// The intake desk is a link to one agent's chat, not a route. It is resolved
// by agent NAME rather than id so the same build works against any
// workspace, and simply hides where no such agent exists.
export const INTAKE_AGENT_NAME = "Mrs.Intake";

/** Capex and People are admin pages: owners and admins only. */
function useIsWorkspaceAdmin(): boolean {
  const { role } = useCurrentMember(useCurrentWorkspace()?.id ?? "");
  return role === "owner" || role === "admin";
}

/** A row whose icon is derived from its destination, as in the desktop tab bar. */
function PageLink({ href, label }: { href: string; label: string }) {
  const { pathname } = useNavigation();
  const Icon = routeIconForPath(href);
  return <PanelLink href={href} icon={<Icon />} label={label} active={isPathWithin(pathname, href)} />;
}

/** Intake, a shortcut to Mrs.Intake's chat at the top of the Work panel. */
export function IntakeShortcut() {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  const { pathname, searchParams } = useNavigation();
  const wsId = useCurrentWorkspace()?.id;
  const { data: agents } = useQuery({ ...agentListOptions(wsId ?? ""), enabled: !!wsId });
  const intake = agents?.find((agent) => !agent.archived_at && agent.name === INTAKE_AGENT_NAME);
  if (!intake) return null;
  const href = p.chatWithAgent(intake.id);
  const Icon = routeIconForPath(href);
  return (
    <PanelList data-matas-link="intake" className="mt-2">
      <PanelLink
        href={href}
        icon={<Icon />}
        label={t(($) => $.nav.intake)}
        // Chat is one route for every agent: only the query names the agent.
        active={pathname === p.chat() && searchParams.get("agent") === intake.id}
      />
    </PanelList>
  );
}

/** Capex, right under the projects in the Work panel. */
export function CapexLink() {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  if (!useIsWorkspaceAdmin()) return null;
  return (
    <PanelList data-matas-link="capex" className="mt-1">
      <PageLink href={p.capex()} label={t(($) => $.nav.capex)} />
    </PanelList>
  );
}

/** People (the route is still /team), beside Squads and members in the Team panel. */
export function PeopleLink() {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  if (!useIsWorkspaceAdmin()) return null;
  return <PageLink href={p.team()} label={t(($) => $.nav.team)} />;
}

/** Overview, under the agents in the Team panel. */
export function AgentOverviewLink() {
  const { t } = useT("layout");
  const p = useWorkspacePaths();
  return <PageLink href={p.agentOverview()} label={t(($) => $.nav.agent_overview)} />;
}
