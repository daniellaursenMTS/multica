"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useWorkspacePaths } from "@multica/core/paths";
import { ProjectsPage } from "@multica/views/projects/components";
import { Diagram, matchesSearch, Overview, ProjectForm, projectSort, usePortfolio } from "./_portfolio/portfolio";
import { PortfolioContext } from "./_portfolio/project-context";

// One list of projects: Multica projects grouped by status, with Portfolio fields and ◇ for a
// diamond, then ClickUp intake that has not been moved yet. Multica's own list stays one click away.
function ProjectList() {
  const router = useRouter();
  const params = useSearchParams();
  const p = useWorkspacePaths();
  const { pf, index, rows, me, isMine, error, loading } = usePortfolio();
  const [creating, setCreating] = useState(false);
  const [showClickup, setShowClickup] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [search, setSearch] = useState("");
  const mine = params.get("filter") === "mine";
  const sort = projectSort(params.get("sort"), mine);
  const open = (id: string) => router.push(p.projectDetail(id));
  // Filter and sort are both in the URL, so a link or reload keeps the view. The sort that is the
  // filter's default stays out of it, so «Mine projekter» keeps opening by activity.
  const setParam = (key: string, v: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (v) next.set(key, v);
    else next.delete(key);
    router.push(`?${next.toString()}`);
  };
  const setFilter = (v: string | null) => setParam("filter", v);

  if (params.get("view") === "classic") return <ProjectsPage />;

  const shown = (mine ? rows.filter(isMine) : rows).filter((r) => matchesSearch(r, search));
  const multica = shown.filter((r) => r.source !== "clickup");
  const clickup = shown.filter((r) => r.source === "clickup");
  const meSlug = index?.people.find((x) => x.name === me)?.slug;

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-6 p-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">Projekter</h1>
            <p className="text-sm text-muted-foreground">
              Klik på et projekt for oversigt, kanban og diamant. ◇ betyder, at projektet har en diamant og projekt-chat.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Søg i projekter"
              placeholder="Søg navn eller nr., fx 1004-2" className="w-56 rounded-md border bg-background px-2 py-1.5 text-sm" />
            <nav className="flex gap-1 rounded-md border p-0.5 text-sm" aria-label="Filter">
              {([[null, "Alle"], ["mine", "Mine projekter"]] as const).map(([k, label]) => (
                <button key={label} type="button" aria-pressed={(k === "mine") === mine} onClick={() => setFilter(k)}
                  className={`rounded px-3 py-1 ${(k === "mine") === mine ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/60"}`}>
                  {label}
                </button>
              ))}
            </nav>
            <nav className="flex gap-1 rounded-md border p-0.5 text-sm" aria-label="Sortering">
              {([["status", "Standard"], ["activity", "Seneste aktivitet"], ["number", "Projektnummer"]] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={sort === k} onClick={() => setParam("sort", k === projectSort(null, mine) ? null : k)}
                  className={`rounded px-3 py-1 ${sort === k ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/60"}`}>
                  {label}
                </button>
              ))}
            </nav>
            {!creating && (
              <button type="button" onClick={() => setCreating(true)} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">
                + Nyt projekt
              </button>
            )}
          </div>
        </header>

        {creating && <ProjectForm mode="create" onCancel={() => setCreating(false)} onDone={(id) => { setCreating(false); open(id); }} />}

        {mine && meSlug && <Diagram url={`/diamond-views/person-${meSlug}.svg`} label="dine projekter" />}

        {loading && <div className="h-64 animate-pulse rounded-lg bg-muted" aria-label="Henter projekter" />}
        {!loading && (multica.length ? <Overview rows={multica} open={open} sort={sort} /> : (
          <p className="text-sm text-muted-foreground">{search.trim() ? `Ingen projekter matcher «${search.trim()}».` : mine ? "Du er ikke med i nogen projekter endnu." : "Ingen projekter endnu."}</p>
        ))}

        <section className="flex flex-col gap-3 border-t pt-6" aria-labelledby="portfolio-context">
          <h2 id="portfolio-context" className="text-sm font-medium">
            <button type="button" onClick={() => setShowContext((v) => !v)} aria-expanded={showContext} aria-controls="portfolio-context-body"
              className="flex items-center gap-2 hover:underline">
              <span className="w-3 text-muted-foreground">{showContext ? "▾" : "▸"}</span>
              Porteføljekontekst <span className="font-normal text-muted-foreground">· tværgående mål, prioriteter og ejer</span>
            </button>
          </h2>
          {showContext && <div id="portfolio-context-body" className="pl-5"><PortfolioContext /></div>}
        </section>

        {clickup.length > 0 && (
          <section className="flex flex-col gap-3 border-t pt-6" aria-labelledby="from-clickup">
            <div>
              <h2 id="from-clickup" className="text-sm font-medium">
                <button type="button" onClick={() => setShowClickup((v) => !v)} aria-expanded={showClickup} aria-controls="clickup-list"
                  className="flex items-center gap-2 hover:underline">
                  <span className="w-3 text-muted-foreground">{showClickup ? "▾" : "▸"}</span>
                  Fra ClickUp <span className="font-normal text-muted-foreground">· {clickup.length} · kun læsning</span>
                </button>
              </h2>
              <p className="pl-5 text-xs text-muted-foreground">
                Intake-projekter, der endnu ikke er flyttet. Åbn et projekt og vælg «Flyt til Multica» for at redigere det og give agenter opgaver.
              </p>
            </div>
            {showClickup && <div id="clickup-list"><Overview rows={clickup} open={open} sort={sort} /></div>}
          </section>
        )}

        <p className="text-xs text-muted-foreground">
          {error && `${error} · `}
          {pf?.synced_at && `ClickUp synkroniseret ${new Date(pf.synced_at).toLocaleString("da-DK")} (skrivebeskyttet) · `}
          <a href="?view=classic" className="underline underline-offset-4">Multicas standardliste</a>
        </p>
      </div>
    </div>
  );
}

// The page reads the URL's search params, which Next requires behind a Suspense boundary.
export default function Page() {
  return (
    <Suspense fallback={<div className="p-6"><div className="h-64 animate-pulse rounded-lg bg-muted" /></div>}>
      <ProjectList />
    </Suspense>
  );
}
