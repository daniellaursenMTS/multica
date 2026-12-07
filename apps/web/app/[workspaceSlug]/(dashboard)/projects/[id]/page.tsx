"use client";

import { Suspense, use, useEffect, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import { ProjectDetail, ProjectDetailSkeleton } from "@multica/views/projects/components";
import { useIssueViewUrlSync } from "../../../../../platform/use-issue-view-url-sync";
import { DiamondTab, OverviewTab, usePortfolio } from "../_portfolio/portfolio";
import { ContextTab, contextAge, parseContext } from "../_portfolio/project-context";
import { DecisionsTab } from "../_portfolio/decision-log";

type Tab = "portfolio" | "diamond" | "context" | "decisions";

// Our tabs used `?view=` until upstream's saved issue views took it over. Old links (bookmarks,
// chat answers, hub pages) land on the same tab under `?tab=`; Kanban became upstream's Issues.
const LEGACY_VIEWS: Record<string, string> = {
  overview: "portfolio",
  kanban: "issues",
  diamond: "diamond",
  context: "context",
  decisions: "decisions",
};

function IssueViewUrlSync({ projectId }: { projectId: string }) {
  useIssueViewUrlSync({ scope_type: "project", scope_id: projectId });
  return null;
}

// A project page: upstream's project (Overview, Issues, Activity) with our tabs beside them:
// Oversigt (data, tasks, history), Diamant, Kontekst (the project context agents read) and
// Beslutninger (the decision log from the project's typed memory). It opens on Oversigt. A
// project without portfolio data is upstream's page as is; ClickUp projects that are not moved
// yet have no Multica project and only show our tabs.
function ProjectPage({ id }: { id: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const p = useWorkspacePaths();
  const { find, project, loading, agents, agentName, chatAgentId, index, rows, viewsKey, me } = usePortfolio();
  // Name suggestions for a new diamond: real people only — never the fictional demo cast.
  // Stakeholders count too, so one person keeps one name whether in a role or beside the diamond.
  const demoHubs = new Set(rows.filter((r) => r.demo && r.hub).map((r) => r.hub as string));
  const people = Array.from(new Set([
    ...(index?.people ?? []).filter((x) => x.roles.some((r) => !demoHubs.has(r.project))).map((x) => x.name),
    ...rows.filter((r) => !r.demo && !r.dia_archived).flatMap((r) => r.dia_spec?.stakeholders?.map((x) => x.name) ?? []),
  ]));
  const row = find(id);
  const projectId = row?.multica_project ?? (row ? null : id);
  const [editing, setEditing] = useState(false);

  const legacy = LEGACY_VIEWS[params.get("view") ?? ""];
  useEffect(() => {
    if (!legacy) return;
    const next = new URLSearchParams(params.toString());
    next.delete("view");
    next.set("tab", legacy);
    router.replace(`?${next.toString()}`);
  }, [legacy, params, router]);

  const tabs: [Tab, string][] = [];
  if (row) tabs.push(["portfolio", "Oversigt"]);
  if ((row?.hub || row?.dia_spec) && !row?.dia_archived) tabs.push(["diamond", "Diamant"]);
  if (row?.multica_project) tabs.push(["context", "Kontekst"], ["decisions", "Beslutninger"]);
  const contextStale = contextAge(parseContext(row?.intake_meta?.ctx_spec)).stale;
  const go = (t: Tab) => {
    const next = new URLSearchParams(params.toString());
    next.set("tab", t);
    router.replace(`?${next.toString()}`);
  };

  const content = (t: Tab): ReactNode => row && (
    <div className="flex flex-col gap-4 p-6">
      {t === "portfolio" && (
        <>
          {row.multica_project && !editing && (
            <button type="button" onClick={() => setEditing(true)}
              className="self-start rounded-md border px-3 py-1 text-sm font-medium hover:bg-accent">
              Opdater felter
            </button>
          )}
          <OverviewTab row={row} chatAgentId={chatAgentId} agentName={agentName} agents={agents} project={project(row)}
            onMoved={(newId) => router.push(p.projectDetail(newId))} openDiamond={row.hub || row.dia_spec ? () => go("diamond") : null}
            editing={editing} setEditing={setEditing} people={people} rows={rows} me={me} />
        </>
      )}
      {t === "diamond" && <DiamondTab row={row} chatAgentId={chatAgentId} people={people} rows={rows} viewsKey={viewsKey} me={me} />}
      {t === "context" && <ContextTab row={row} me={me} />}
      {t === "decisions" && row.multica_project && <DecisionsTab projectId={row.multica_project} />}
    </div>
  );
  const label = (t: Tab, text: string) => (
    <>
      {t === "diamond" && <span className="text-[#CF022D]">◇</span>}{text}
      {t === "context" && contextStale && <span className="text-[#CF022D]" title="Ikke ændret i 30 dage">•</span>}
    </>
  );
  const badge = row && (row.hub || row.number || row.demo) ? (
    <span className="flex shrink-0 items-center gap-1.5 text-sm">
      {row.hub && <span className="text-[#CF022D]" title="Har diamant">◇</span>}
      {row.number && <span className="rounded border px-1.5 py-0.5 tabular-nums text-muted-foreground" title="Projektnummer">{row.number}</span>}
      {row.demo && <span className="rounded bg-muted px-1.5 py-0.5 text-xs uppercase">demo</span>}
    </span>
  ) : null;

  // Until the portfolio has loaded, the id may be a ClickUp project, and a Multica project would
  // open on upstream's tab and then jump to Oversigt.
  if (legacy || loading) return <ProjectDetailSkeleton />;

  // A Multica project: upstream's page with our tabs.
  if (projectId) {
    return (
      <>
        <Suspense fallback={null}><IssueViewUrlSync projectId={projectId} /></Suspense>
        <ProjectDetail projectId={projectId} badge={badge}
          defaultTab={row ? "portfolio" : undefined}
          extraTabs={tabs.map(([t, text]) => ({ value: t, label: label(t, text), content: content(t) }))} />
      </>
    );
  }

  // A ClickUp project not moved to Multica yet: our tabs only.
  const asked = params.get("tab");
  const tab: Tab = tabs.some(([t]) => t === asked) ? (asked as Tab) : "portfolio";
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-3 border-b px-6 pt-4">
        <AppLink href={p.projects()} className="self-start text-sm text-muted-foreground hover:text-foreground">← Projekter</AppLink>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">{row?.name}</h1>
          {badge}
        </div>
        <nav className="-mb-px flex gap-4 text-sm" aria-label="Projektvisning">
          {tabs.map(([t, text]) => (
            <button key={t} type="button" aria-current={tab === t ? "page" : undefined} onClick={() => go(t)}
              className={`flex items-center gap-1 border-b-2 pb-2 ${tab === t ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {label(t, text)}
            </button>
          ))}
        </nav>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {content(tab)}
      </div>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <Suspense fallback={<div className="p-6"><div className="h-64 animate-pulse rounded-lg bg-muted" /></div>}>
      <ProjectPage id={id} />
    </Suspense>
  );
}
