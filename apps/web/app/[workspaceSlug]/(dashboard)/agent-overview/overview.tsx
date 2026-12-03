"use client";

import { useMemo, useRef, useState } from "react";
import { useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { AppLink } from "@multica/views/navigation";
import { useText } from "../projects/_portfolio/portfolio";

// Agents → Overview: who the agents are, what they do and who hands work to whom. The drawing and
// its data are generated outside Multica (matas-ai-automation/diamond/render_agents.py, daily with
// the diamonds) and served to workspace members from /agent-views.

export interface OverviewAgent {
  id: string;
  name: string;
  group: string;
  purpose: string | null;
  model: string | null;
  runtime: string | null;
  private: boolean;
  max_concurrent_tasks: number | null;
  has_instructions: boolean;
  runs_30d: number;
  last_run_at?: string | null;
  archived?: boolean;
  autopilots: { title: string; when: string; status: string }[];
}
export interface OverviewEdge {
  from: string;
  to: string;
  instruction: boolean;
  label: string | null;
  actual: number;
  sources: string[];
}
export interface OverviewData {
  as_of: string;
  workspace_id: string | null;
  days: number;
  groups: { key: string; label: string }[];
  agents: OverviewAgent[];
  edges: OverviewEdge[];
}

const LINES: { kind: string; stroke: string; dash?: string; text: (days: number) => string }[] = [
  { kind: "used", stroke: "#335169", text: (d) => `Står i instruktionen. Tallet er overdragelser de sidste ${d} dage.` },
  { kind: "unused", stroke: "rgba(0,38,67,0.38)", dash: "5,4", text: (d) => `Står i instruktionen, men er ikke brugt i ${d} dage.` },
  { kind: "unlisted", stroke: "#CF022D", dash: "2,3", text: () => "Er brugt, men står ikke i instruktionen." },
  { kind: "autopilot", stroke: "#516B7F", text: () => "En autopilot starter agenten (hvornår står i autopiloten)." },
];

/** Which drawing the page shows: the tree (like «Mine projekter») or the network of hand-offs. */
export type View = "tree" | "network";
const FILES: Record<View, string> = { tree: "/agent-views/overview.svg", network: "/agent-views/network.svg" };

// The tree's card borders, as build.py's STATE draws them (person_view's legend).
const CARDS: { state: string; fill: string; stroke: string; dash?: string; opacity?: number; text: (days: number) => string }[] = [
  { state: "updated", fill: "#FFFFFF", stroke: "#002643", text: () => "Kørt inden for 7 dage." },
  { state: "waiting", fill: "rgba(0,38,67,0.03)", stroke: "rgba(0,38,67,0.35)", text: () => "Ingen kørsel i 7 dage." },
  { state: "overdue", fill: "#FFFFFF", stroke: "#CF022D", text: () => "Giver arbejde videre, som ikke står i instruktionen." },
  { state: "vacant", fill: "rgba(0,38,67,0.02)", stroke: "rgba(0,38,67,0.35)", dash: "4,3", text: () => "Ingen instruktion." },
  { state: "ghost", fill: "rgba(0,38,67,0.03)", stroke: "rgba(0,38,67,0.35)", opacity: 0.4, text: () => "Arkiveret." },
];

/** The tree's card borders and the colours of «giver til», explained on the page too: the drawing
 *  scales and its own legend sits at the bottom. */
export function TreeLegend({ days }: { days: number }) {
  return (
    <div className="flex flex-col gap-1.5 text-sm text-muted-foreground">
      <ul className="flex flex-col gap-1.5" aria-label="Forklaring af kortene">
        {CARDS.map((c) => (
          <li key={c.state} className="flex items-center gap-2">
            <span className="shrink-0 rounded bg-[#F7F6F5] px-1.5 py-1 leading-none">
              <svg width="24" height="12" aria-hidden="true" className="block" opacity={c.opacity}>
                <rect x="0.6" y="0.6" width="22.8" height="10.8" rx="2" fill={c.fill} stroke={c.stroke} strokeDasharray={c.dash} />
              </svg>
            </span>
            <span>{c.text(days)}</span>
          </li>
        ))}
      </ul>
      <p>
        Under hvert kort står, hvem agenten giver arbejde til, og hvor mange gange de sidste {days} dage, og hvad der starter den.
        I «giver til» er <span className="text-[#CF022D]">rød</span> brugt, men står ikke i instruktionen,
        og <span className="opacity-70">grå</span> står i instruktionen, men er ikke brugt i {days} dage.
        En agent, hvis instruktion giver arbejde til to eller flere i gruppen, står over dem, med sin tekst ved siden af kortet.
      </p>
    </div>
  );
}

/** The network's line types, explained on the page too: the drawing scales and its own legend sits at the bottom. */
export function Legend({ days }: { days: number }) {
  return (
    <ul className="flex flex-col gap-1.5 text-sm text-muted-foreground" aria-label="Forklaring af linjetyperne">
      {LINES.map((l) => (
        <li key={l.kind} className="flex items-center gap-2">
          {/* on the drawing's own paper, so the line colours read the same in the dark theme */}
          <span className="shrink-0 rounded bg-[#F7F6F5] px-1.5 py-1 leading-none">
            <svg width="32" height="8" aria-hidden="true" className="block">
              <line x1="0" y1="4" x2="32" y2="4" stroke={l.stroke} strokeWidth="1.6" strokeDasharray={l.dash} />
            </svg>
          </span>
          <span>{l.text(days)}</span>
        </li>
      ))}
    </ul>
  );
}

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2];

/** The drawing on the light paper it was drawn for, in both themes. It opens fitted to the width
 *  of the screen, so all of it shows on a phone too; zooming in makes it scroll both ways. */
export function Drawing({ view = "tree" }: { view?: View }) {
  const { text, error } = useText(FILES[view]);
  const box = useRef<HTMLDivElement>(null);
  // null: fitted to the width; a number: that share of the drawing's own size
  const [zoom, setZoom] = useState<number | null>(null);
  const width = useMemo(() => Number(text?.match(/viewBox="0 0 (\d+(?:\.\d+)?) /)?.[1]) || 0, [text]);
  if (error) return <p className="text-sm text-muted-foreground">{error}</p>;
  if (!text) return <div className="h-64 animate-pulse rounded-lg bg-muted" aria-label="Henter tegningen" />;
  // What the fitted drawing is shown at, so − and + step on from what the reader sees.
  const shown = () => zoom ?? (width && box.current?.clientWidth ? box.current.clientWidth / width : 1);
  const zoomIn = () => setZoom(ZOOMS.find((z) => z > shown() + 0.01) ?? ZOOMS[ZOOMS.length - 1]!);
  const zoomOut = () => setZoom([...ZOOMS].reverse().find((z) => z < shown() - 0.01) ?? ZOOMS[0]!);
  const button = "rounded-md border px-2.5 py-1 text-sm hover:bg-accent disabled:opacity-50";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Zoom i tegningen">
        <button type="button" className={button} onClick={zoomOut} aria-label="Zoom ud">−</button>
        <span className="min-w-14 text-center text-sm tabular-nums text-muted-foreground" aria-live="polite">
          {zoom === null ? "Tilpasset" : `${Math.round(zoom * 100)} %`}
        </span>
        <button type="button" className={button} onClick={zoomIn} aria-label="Zoom ind">+</button>
        <button type="button" className={button} onClick={() => setZoom(null)} disabled={zoom === null}>Tilpas til bredden</button>
        <button type="button" className={button} onClick={() => setZoom(1)} disabled={zoom === 1}>100 %</button>
      </div>
      <div ref={box} className="overflow-auto rounded-lg border bg-[#F7F6F5]" data-testid="agent-overview-drawing">
        {/* Generated by our own renderer, which escapes every text node. */}
        <div
          className="[&_svg]:block [&_svg]:h-auto [&_svg]:w-full [&_svg]:max-w-none"
          style={{ width: zoom === null || !width ? "100%" : `${Math.round(width * zoom)}px` }}
          data-zoom={zoom ?? "fit"}
          data-view={view}
          dangerouslySetInnerHTML={{ __html: text }}
        />
      </div>
    </div>
  );
}

const runtimeName = (a: OverviewAgent) => a.runtime ?? "—";

export function AgentTable({ data }: { data: OverviewData }) {
  const p = useWorkspacePaths();
  const groupLabel = useMemo(() => new Map(data.groups.map((g) => [g.key, g.label])), [data.groups]);
  const th = "px-3 py-2 font-medium";
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-[960px] text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b">
            <th className={th}>Agent</th><th className={th}>Formål</th><th className={th}>Model</th><th className={th}>Runtime</th>
            <th className={th}>Privat</th><th className={`${th} text-right`}>Samtidige</th><th className={th}>Autopiloter</th>
            <th className={`${th} text-right`}>Kørsler {data.days} dage</th>
          </tr>
        </thead>
        <tbody>
          {data.agents.map((a) => (
            <tr key={a.id} className="border-b align-top last:border-0">
              <td className="px-3 py-2">
                <AppLink href={p.agentDetail(a.id)} className="font-medium hover:underline">{a.name}</AppLink>
                <div className="text-xs text-muted-foreground">
                  {a.archived ? "arkiveret" : a.has_instructions ? groupLabel.get(a.group)?.toLowerCase() : "ingen instruktion"}
                </div>
              </td>
              <td className="px-3 py-2 text-muted-foreground">{a.purpose ?? "—"}</td>
              <td className="px-3 py-2 font-mono text-xs">{a.model ?? "—"}</td>
              <td className="px-3 py-2">{runtimeName(a)}</td>
              <td className="px-3 py-2">{a.private ? "Ja" : "Nej"}</td>
              <td className="px-3 py-2 text-right tabular-nums">{a.max_concurrent_tasks ?? "—"}</td>
              <td className="px-3 py-2">
                {a.autopilots.length ? (
                  <ul className="flex flex-col gap-0.5">
                    {a.autopilots.map((ap) => (
                      <li key={ap.title}>{ap.title} <span className="text-muted-foreground">· {ap.when}{ap.status === "active" ? "" : " · på pause"}</span></li>
                    ))}
                  </ul>
                ) : "—"}
              </td>
              <td className="px-3 py-2 text-right tabular-nums">{a.runs_30d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Where the drawing and reality part: instructed but unused, and used but not instructed. */
export function Mismatches({ data }: { data: OverviewData }) {
  const unused = data.edges.filter((e) => e.instruction && !e.actual);
  const unlisted = data.edges.filter((e) => !e.instruction && e.actual);
  if (!unused.length && !unlisted.length) return null;
  const line = (e: OverviewEdge) => `${e.from} → ${e.to}`;
  return (
    <div className="grid gap-4 text-sm md:grid-cols-2">
      <section aria-labelledby="ao-unused">
        <h2 id="ao-unused" className="mb-1 font-medium">I instruktionen, ikke brugt i {data.days} dage</h2>
        {unused.length ? (
          <ul className="flex flex-col gap-0.5 text-muted-foreground">
            {unused.map((e) => <li key={line(e)}>{line(e)} · {e.label}</li>)}
          </ul>
        ) : <p className="text-muted-foreground">Ingen.</p>}
      </section>
      <section aria-labelledby="ao-unlisted">
        <h2 id="ao-unlisted" className="mb-1 font-medium">Brugt, men ikke i instruktionen</h2>
        {unlisted.length ? (
          <ul className="flex flex-col gap-0.5 text-muted-foreground">
            {unlisted.map((e) => <li key={line(e)}>{line(e)} · {e.actual}×</li>)}
          </ul>
        ) : <p className="text-muted-foreground">Ingen.</p>}
      </section>
    </div>
  );
}

export function AgentOverview() {
  const workspace = useCurrentWorkspace();
  const { text, error } = useText("/agent-views/overview.json");
  const data = useMemo<OverviewData | null>(() => {
    if (!text) return null;
    try {
      return JSON.parse(text) as OverviewData;
    } catch {
      return null;
    }
  }, [text]);
  const days = data?.days ?? 30;
  const asOf = data?.as_of ? new Date(data.as_of).toLocaleString("da-DK", { dateStyle: "medium", timeStyle: "short" }) : null;
  const other = data?.workspace_id && workspace?.id && data.workspace_id !== workspace.id;
  // The tree is the default; the network stays a choice until Daniel has picked one (MATA-371).
  const [view, setView] = useState<View>("tree");
  const tab = (v: View) =>
    `rounded-md px-3 py-1 text-sm ${view === v ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground"}`;
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        <header className="flex flex-col gap-1">
          <h1 className="text-lg font-semibold">Agents · Overview</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Alle agenter grupperet efter rolle, og hvem der giver arbejde til hvem: overdragelser, der står i agenternes instruktioner,
            dem der faktisk er sket de sidste {days} dage, og hvilken autopilot der starter hvilken agent.
            {asOf && ` Tegnet ${asOf}.`}
          </p>
          {other && <p className="text-sm text-[#9a6700]">Overblikket er tegnet for et andet workspace end dette.</p>}
        </header>
        <div className="flex self-start rounded-lg bg-muted p-1" role="group" aria-label="Tegning">
          <button type="button" className={tab("tree")} aria-pressed={view === "tree"} onClick={() => setView("tree")}>Træ</button>
          <button type="button" className={tab("network")} aria-pressed={view === "network"} onClick={() => setView("network")}>Netværk</button>
        </div>
        {view === "tree" ? <TreeLegend days={days} /> : <Legend days={days} />}
        {/* keyed by view, so a switch opens the other drawing fitted to the width again */}
        <Drawing key={view} view={view} />
        {error && !data && <p className="text-sm text-muted-foreground">{error}</p>}
        {data && <Mismatches data={data} />}
        {data && <AgentTable data={data} />}
        <p className="text-xs text-muted-foreground">
          Tegningen tilpasser sig skærmens bredde; zoom ind for at læse detaljer. Den opdateres dagligt sammen med diamanterne, og når nogen kører <code>diamond/render_agents.py --write</code>.
          Den viser navn, formål, model, runtime og relationer, aldrig instruktionernes tekst.
        </p>
      </div>
    </div>
  );
}
