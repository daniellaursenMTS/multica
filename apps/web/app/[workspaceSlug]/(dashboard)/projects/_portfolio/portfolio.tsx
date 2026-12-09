"use client";
import { loadUsage } from "./capex-usage-api";
import { usageTotal, usageToday, daysBefore, type CapexManual } from "./capex-usage";
export type { CapexDay, CapexManual } from "./capex-usage";

import { useEffect, useMemo, useState } from "react";
import { useAuthStore } from "@multica/core/auth";
import { api } from "@multica/core/api";
import type { Agent, DashboardUsageDaily, Issue, IssueMetadata, IssueMetadataValue, Project, ProjectStatus } from "@multica/core/types";
import { issueKeys } from "@multica/core/issues/queries";
import { issueRouteRef, useCurrentWorkspace, useWorkspacePaths } from "@multica/core/paths";
import { agentListOptions, memberListOptions } from "@multica/core/workspace/queries";
import { AppLink } from "@multica/views/navigation";
import { estimateCost } from "@multica/views/runtimes";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { diamondAccess, parseContext, useIsAdmin } from "./project-context";
import {
  addProjectDocuments,
  DOCUMENT_ACCEPT,
  uploadProjectFiles,
} from "./portfolio-attachments";
import { similarName } from "./person-name";

// Projects (Matas): every Multica project plus the ClickUp intake in one list, grouped by status
// like ClickUp. A project page has Oversigt, Kanban (Multica's own view) and Diamant.
// All data is generated outside Multica (matas-ai-automation: portfolio/sync_intake.py,
// diamond/render_views.py) and served read-only from /diamond-views.

export type RoleCode = "bo" | "po" | "plo" | "to";
export interface Row {
  source: "clickup" | "hub" | "multica";
  id: string;
  name: string;
  /** Projektnummer, e.g. 1004-2: the Capex number and a sequence. The server sets it once. */
  number?: string | null;
  url: string | null;
  status: string;
  status_color?: string;
  assignees: { name?: string; initials?: string; color?: string }[];
  priority: string | null;
  start_date: string | null;
  due_date: string | null;
  updated: string | null;
  /** Latest work in the project: a comment, agent run or edit on one of its issues. */
  activity?: string | null;
  description: string;
  subtasks: number;
  fields: Record<string, unknown>;
  hub?: string | null;
  demo?: boolean;
  notes?: number;
  diamond?: Record<RoleCode, { person: string | null; state: string; text: string; confirmed?: boolean }>;
  multica_project?: string | null;
  intake_issue?: string | null;
  intake_meta?: IssueMetadata;
  lead_id?: string | null;
  dia_spec?: DiaSpec | null;
  dia_pending?: boolean;
  dia_error?: string | null;
  dia_archived?: boolean;
}
export interface Portfolio { synced_at: string | null; as_of: string; rows: Row[] }
export interface Index {
  as_of: string;
  accounts: Record<string, string>;
  people: { name: string; slug: string; roles: { project: string; role: RoleCode | "pl" }[] }[]; // pl: the project lead
}

export const PROJECT_CHAT_AGENT_NAME = "Projekt-chat";
const STATUS_ORDER = ["stopped", "review", "in progress", "open", "closed"];
const STATUS_COLOR: Record<string, string> = { stopped: "#d33d44", review: "#5f55ee", "in progress": "#1090e0", open: "#87909e", closed: "#2f9e44" };
export const ROLE_NAME: Record<RoleCode, string> = { bo: "Business Owner", po: "Product Owner", plo: "Platform Owner", to: "Technical Owner" };
export const STATE_TEXT: Record<string, string> = { updated: "opdateret", due: "snart", overdue: "bagud", waiting: "afventer", vacant: "ikke besat" };
export const FIELD_ROWS: [string, string][] = [
  ["wof", "💡 WOF Score"], ["urgency", "Urgency Score"], ["cv", "CV Score (Commercial value)"], ["sw", "SW Score (Smarter Work)"],
  ["ts", "TS Score (T-shirt size)"], ["tshirt_size", "T-shirt Size"], ["smarter_work", "Smarter Work"],
  ["commercial_value", "Commercial Value"], ["activation_channel", "Activation channel / Connector"],
  ["manual_handling_time", "Manual handling time"], ["saved_time", "Saved time per workflow"],
  ["trigger_type", "Trigger type"], ["success_metrics", "Success metrics"], ["capex", "Capex"],
];

export function useText(url: string | null) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!url) return;
    let live = true;
    setText(null);
    setError(null);
    // In token mode the app keeps its token in localStorage and sends no auth cookie.
    let token: string | null = null;
    try {
      token = window.localStorage.getItem("multica_token");
    } catch {
      token = null;
    }
    fetch(url, { cache: "no-store", credentials: "include", headers: token ? { Authorization: `Bearer ${token}` } : undefined })
      .then(async (r) => (r.ok ? r.text() : Promise.reject(new Error(await r.text()))))
      .then((t) => live && setText(t))
      .catch((e: Error) => live && setError(e.message || "Kunne ikke hente data."));
    return () => {
      live = false;
    };
  }, [url]);
  return { text, error };
}

/** Diagrams are generated by our own renderer, which escapes every text node. */
export function Diagram({ url, label }: { url: string; label: string }) {
  const { text, error } = useText(url);
  if (error) return <p className="text-sm text-muted-foreground">{error}</p>;
  if (!text) return <div className="h-64 animate-pulse rounded-lg bg-muted" aria-label={`Henter ${label}`} />;
  return (
    <div className="overflow-x-auto rounded-lg border bg-[#F7F6F5]">
      <div className="min-w-[960px] [&_svg]:block [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: text }} />
    </div>
  );
}

export const show = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0) ? "—" : Array.isArray(v) ? v.join(", ") : String(v);
export const date = (d: string | null) => (d ? new Date(d).toLocaleDateString("da-DK", { day: "numeric", month: "short", year: "numeric" }) : "—");

// Issues the page and the Mac's syncs write on their own: intake fields, Capex usage and the
// Capex register. Their metadata writes bump last_activity_at without anyone working on the project.
const BOOKKEEPING_KEYS = ["pf_intake", "capex_usage", "capex_register"];
/** Latest activity per project; issues without last_activity_at count by updated_at. */
export function projectActivity(issues: Issue[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const i of issues) {
    if (!i.project_id || BOOKKEEPING_KEYS.some((k) => i.metadata?.[k])) continue;
    const at = i.last_activity_at ?? i.updated_at;
    const prev = out.get(i.project_id);
    if (at && (!prev || at > prev)) out.set(i.project_id, at);
  }
  return out;
}
export type ProjectSort = "status" | "activity" | "number";
/** The list's sort: one in the URL wins; without it «Mine projekter» opens newest activity first. */
export const projectSort = (sort: string | null, mine: boolean): ProjectSort =>
  sort === "status" || sort === "activity" || sort === "number" ? sort : mine ? "activity" : "status";
const byActivity = (a: Row, b: Row) => (b.activity ?? "").localeCompare(a.activity ?? "");
/** By project number, 1004-2 before 1004-12; projects without one last, by name. */
export const byNumber = (a: Row, b: Row) =>
  !a.number !== !b.number ? (a.number ? -1 : 1)
    : (a.number ?? "").localeCompare(b.number ?? "", "da", { numeric: true }) || a.name.localeCompare(b.name, "da");
/** «[1004-2] Navn», as titles and mails write a project with a number. */
export const numbered = (r: Pick<Row, "name" | "number">) => (r.number ? `[${r.number}] ${r.name}` : r.name);
/** Search the list by name, project number or Capex; every word must match. */
export function matchesSearch(r: Row, q: string): boolean {
  const text = [r.name, r.number, r.fields.capex, ...((r.fields.team as string[] | undefined) ?? [])].filter(Boolean).join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.includes(w));
}

// ---- Project fields kept in Multica (step 3) -------------------------------------------------
// A project's intake fields live as metadata on one "intake issue" in the project (pf_intake).
// Only what people enter is stored; CV/SW/TS/WOF are computed here exactly as ClickUp does.
const PF_STATUSES = ["open", "in progress", "review", "stopped", "closed"] as const;
export const PF_TO_PROJECT: Record<string, ProjectStatus> = {
  open: "planned", "in progress": "in_progress", review: "in_progress", stopped: "paused", closed: "completed",
};
export const PROJECT_TO_PF: Record<string, string> = { planned: "open", in_progress: "in progress", paused: "stopped", completed: "closed", cancelled: "closed" };
const SCALE = { tshirt_size: ["1 · Triviel (< 1 dag)", "2 · Lille", "3 · Mellem", "4 · Stor (uger)", "5 · Meget stor"],
  smarter_work: ["1", "2", "3", "4", "5 · Fjerner manuelt arbejde helt"], commercial_value: ["1", "2", "3", "4", "5 · Høj forretningsværdi"],
  urgency: ["1 · Kan vente", "2", "3", "4", "5 · Haster"] } as const;
type PfForm = {
  name: string; description: string; status: string; priority: string; start_date: string; due_date: string;
  tshirt_size: string; smarter_work: string; commercial_value: string; urgency: string; team: string;
  activation_channel: string; manual_handling_time: string; saved_time: string; trigger_type: string; success_metrics: string;
  capex: string;
};
const META_KEYS: (keyof PfForm)[] = ["tshirt_size", "smarter_work", "commercial_value", "urgency", "team",
  "activation_channel", "manual_handling_time", "saved_time", "trigger_type", "success_metrics", "capex"];
const NUMERIC = new Set(["tshirt_size", "smarter_work", "commercial_value", "urgency", "manual_handling_time", "saved_time"]);

export function fieldsFromMeta(m: IssueMetadata | undefined): Record<string, unknown> {
  if (!m) return {};
  const n = (k: string) => (typeof m[`pf_${k}`] === "number" ? (m[`pf_${k}`] as number) : m[`pf_${k}`] ? Number(m[`pf_${k}`]) : null);
  const list = (k: string) => (m[`pf_${k}`] ? String(m[`pf_${k}`]).split(",").map((x) => x.trim()).filter(Boolean) : null);
  const ts = n("tshirt_size"), sw = n("smarter_work"), cv = n("commercial_value"), u = n("urgency");
  const tsScore = ts ? 6 - ts : null;
  return {
    tshirt_size: ts, smarter_work: sw, commercial_value: cv, urgency: u,
    ts: tsScore, sw, cv, wof: tsScore && sw && cv && u ? cv + tsScore + sw + u : null,
    team: list("team"), activation_channel: list("activation_channel"), manual_handling_time: n("manual_handling_time"),
    saved_time: n("saved_time"), trigger_type: list("trigger_type"), success_metrics: list("success_metrics"),
    capex_id: m.pf_capex ? String(m.pf_capex) : null,
  };
}

function emptyForm(row?: Row | null, project?: Project | null): PfForm {
  const m = row?.intake_meta ?? {};
  const g = (k: string) => (m[`pf_${k}`] === undefined ? "" : String(m[`pf_${k}`]));
  return {
    name: project?.title ?? row?.name ?? "", description: project?.description ?? row?.description ?? "",
    status: g("status") || row?.status || "open", priority: project?.priority && project.priority !== "none" ? project.priority : "",
    start_date: (project?.start_date ?? row?.start_date ?? "")?.slice(0, 10) ?? "", due_date: (project?.due_date ?? row?.due_date ?? "")?.slice(0, 10) ?? "",
    tshirt_size: g("tshirt_size"), smarter_work: g("smarter_work"), commercial_value: g("commercial_value"), urgency: g("urgency"),
    team: g("team") || ((row?.fields.team as string[] | undefined) ?? []).join(", "), activation_channel: g("activation_channel"),
    manual_handling_time: g("manual_handling_time"), saved_time: g("saved_time"), trigger_type: g("trigger_type"), success_metrics: g("success_metrics"),
    capex: g("capex"),
  };
}

// ---- Capex -----------------------------------------------------------------------------------
// The Capex numbers live as one JSON value (capex_catalog) on a dedicated «Capex-register» issue;
// a project points at one by its stable id in pf_capex on its intake issue. Admins edit the list
// on the Capex page; ids never change, so renaming a number keeps its projects.
// Manual entries carry usage Multica never saw (e.g. Claude Code sessions that built the setup),
// as monthly history and 45 days of daily detail in separate completed issues. Shared importers
// keep Claude Code and Codex entries current. An entry with project_id follows that project's Capex.
export interface CapexItem { id: string; number: string; description: string; active: boolean }
export interface CapexCatalog { usd_dkk: number; items: CapexItem[] }
const EMPTY_CAPEX: CapexCatalog = { usd_dkk: 6.9, items: [] };

export function useCapex() {
  const workspace = useCurrentWorkspace();
  return useQuery({
    queryKey: ["capex", workspace?.id],
    enabled: !!workspace?.id,
    queryFn: async () => {
      const [res, manual] = await Promise.all([api.listIssues({ metadata: { capex_register: true }, limit: 2 }), loadUsage()]);
      if (res.issues.length > 1) throw new Error("Dubleret Capex-register");
      const issue = res.issues[0] ?? null;
      let catalog = EMPTY_CAPEX;
      try {
        const raw = issue?.metadata.capex_catalog;
        if (typeof raw === "string") catalog = { ...EMPTY_CAPEX, ...JSON.parse(raw) };
      } catch { throw new Error("Capex-registret kunne ikke læses"); }
      return { issueId: issue?.id ?? null, ...catalog, manual };
    },
  });
}

export async function saveCapex(issueId: string | null, catalog: CapexCatalog): Promise<string> {
  let id = issueId;
  if (!id) {
    id = (await api.createIssue({ title: "Capex-register", status: "done", allow_duplicate: true,
      description: "Capex-numre for projekterne. Redigeres på Capex-siden i Multica; ret ikke metadata i hånden." })).id;
    await api.setIssueMetadataKey(id, "capex_register", true);
  }
  await api.setIssueMetadataKey(id, "capex_catalog", JSON.stringify({ items: catalog.items, usd_dkk: catalog.usd_dkk }));
  return id;
}

/** Create or edit a project's Portfolio fields. Creating makes a Multica project plus its intake issue;
 *  editing an existing hub project without one adds the intake issue. */
export function ProjectForm({ mode, row, project, onDone, onCancel }: {
  mode: "create" | "edit"; row?: Row | null; project?: Project | null; onDone: (projectId: string) => void; onCancel: () => void;
}) {
  const me = useAuthStore((s) => s.user?.id ?? null);
  const qc = useQueryClient();
  const [f, setF] = useState<PfForm>(() => emptyForm(row, project));
  const capex = useCapex();
  const set = (k: keyof PfForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const editsProject = mode === "create" || row?.source === "multica";
  const save = useMutation({
    mutationFn: async () => {
      let projectId = row?.multica_project ?? project?.id ?? null;
      const projectData = {
        title: f.name.trim(), description: f.description.trim() || undefined, status: PF_TO_PROJECT[f.status] ?? "planned",
        priority: (f.priority || "none") as Project["priority"], start_date: f.start_date || undefined, due_date: f.due_date || undefined,
      };
      if (!projectId) {
        projectId = (await api.createProject({ ...projectData, ...(me ? { lead_type: "member" as const, lead_id: me } : {}) })).id;
      } else if (editsProject) {
        await api.updateProject(projectId, { ...projectData, start_date: f.start_date || null, due_date: f.due_date || null });
      }
      let intake = row?.intake_issue ?? null;
      if (!intake) {
        intake = (await api.createIssue({ title: `Intake — ${f.name.trim()}`, project_id: projectId, status: "done",
          description: "Portfolio-felter for projektet. Felterne ligger som metadata (pf_*) og redigeres fra Portfolio." })).id;
        await api.setIssueMetadataKey(intake, "pf_intake", true);
      }
      await api.setIssueMetadataKey(intake, "pf_status", f.status);
      const old = row?.intake_meta ?? {};
      for (const k of META_KEYS) {
        const v = f[k].trim();
        const key = `pf_${k}`;
        if (!v) { if (old[key] !== undefined) await api.deleteIssueMetadataKey(intake, key); continue; }
        const value: IssueMetadataValue = NUMERIC.has(k) ? Number(v.replace(",", ".")) : v;
        if (old[key] !== value) await api.setIssueMetadataKey(intake, key, value);
      }
      return projectId;
    },
    onSuccess: (projectId) => {
      qc.invalidateQueries({ queryKey: ["portfolio"] });
      onDone(projectId);
    },
  });
  const input = "rounded-md border bg-background px-2 py-1.5";
  const scale = (k: keyof typeof SCALE, label: string) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select id={`pf-${k}`} value={f[k]} onChange={set(k)} className={input}>
        <option value="">—</option>
        {SCALE[k].map((t, i) => <option key={i} value={String(i + 1)}>{t}</option>)}
      </select>
    </label>
  );
  const preview = fieldsFromMeta(Object.fromEntries(META_KEYS.filter((k) => f[k]).map((k) => [`pf_${k}`, NUMERIC.has(k) ? Number(f[k]) : f[k]])));
  return (
    <form className="flex flex-col gap-4 rounded-lg border p-4" onSubmit={(e) => { e.preventDefault(); if (f.name.trim()) save.mutate(); }}>
      <div className="text-sm font-medium">{mode === "create" ? "Nyt projekt" : "Opdater felter"}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">Navn</span>
          <input id="pf-name" required value={f.name} onChange={set("name")} disabled={!editsProject} className={input} autoFocus={mode === "create"} />
        </label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">Beskrivelse</span>
          <textarea id="pf-description" rows={3} value={f.description} onChange={set("description")} disabled={!editsProject} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Status</span>
          <select id="pf-status" value={f.status} onChange={set("status")} className={input}>{PF_STATUSES.map((x) => <option key={x}>{x}</option>)}</select>
        </label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Priority</span>
          <select id="pf-priority" value={f.priority} onChange={set("priority")} disabled={!editsProject} className={input}>
            <option value="">—</option>{["urgent", "high", "medium", "low"].map((x) => <option key={x}>{x}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Start</span>
          <input id="pf-start" type="date" value={f.start_date} onChange={set("start_date")} disabled={!editsProject} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Due date</span>
          <input id="pf-due" type="date" value={f.due_date} onChange={set("due_date")} disabled={!editsProject} className={input} /></label>
        {scale("tshirt_size", "T-shirt Size")}{scale("smarter_work", "Smarter Work")}
        {scale("commercial_value", "Commercial Value")}{scale("urgency", "Urgency")}
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Team (komma-separeret)</span>
          <input id="pf-team" value={f.team} onChange={set("team")} className={input} placeholder="Group Digital, Legal" /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Activation channel / Connector</span>
          <input id="pf-activation" value={f.activation_channel} onChange={set("activation_channel")} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Manual handling time (timer)</span>
          <input id="pf-manual" inputMode="decimal" value={f.manual_handling_time} onChange={set("manual_handling_time")} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Saved time per workflow (timer)</span>
          <input id="pf-saved" inputMode="decimal" value={f.saved_time} onChange={set("saved_time")} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Trigger type</span>
          <input id="pf-trigger" value={f.trigger_type} onChange={set("trigger_type")} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm"><span className="text-muted-foreground">Success metrics</span>
          <input id="pf-success" value={f.success_metrics} onChange={set("success_metrics")} className={input} /></label>
        <label className="flex flex-col gap-1 text-sm sm:col-span-2"><span className="text-muted-foreground">Capex</span>
          <select id="pf-capex" value={f.capex} onChange={set("capex")} className={input}>
            <option value="">Intet Capex</option>
            {(capex.data?.items ?? []).filter((c) => c.active || c.id === f.capex).map((c) => (
              <option key={c.id} value={c.id}>{c.number} · {c.description}{c.active ? "" : " (lukket)"}</option>
            ))}
          </select>
          {!capex.data?.items.length && <span className="text-xs text-muted-foreground">Der er ingen Capex-numre endnu. En administrator opretter dem på Capex-siden.</span>}
          {row?.number ? (
            <span className="text-xs text-muted-foreground">Projektnummer {row.number}. Det ændres ikke, heller ikke hvis projektet skifter Capex.</span>
          ) : f.capex && <span className="text-xs text-muted-foreground">Projektet får et projektnummer i Capex'ets serie, når du gemmer.</span>}
        </label>
      </div>
      <p className="text-xs text-muted-foreground tabular-nums">
        Scorer: 💡 WOF {show(preview.wof)} = CV {show(preview.cv)} + TS {show(preview.ts)} + SW {show(preview.sw)} + Urgency {show(preview.urgency)}
        {!editsProject && " · Navn, beskrivelse, prioritet og datoer ændres på projektets egen side i Multica."}
      </p>
      {save.error && <p className="text-sm text-[#CF022D]">Kunne ikke gemme: {(save.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!f.name.trim() || save.isPending}
          className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50">
          {save.isPending ? "Gemmer …" : mode === "create" ? "Opret projekt" : "Gem felter"}
        </button>
        <button type="button" onClick={onCancel} className="rounded-md border px-3 py-1.5 text-sm">Annullér</button>
      </div>
    </form>
  );
}

export function StatusPill({ status, color }: { status: string; color?: string }) {
  return (
    <span className="inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-white"
      style={{ background: color || STATUS_COLOR[status] || "#87909e" }}>
      {status}
    </span>
  );
}

export function Avatars({ people }: { people: Row["assignees"] }) {
  if (!people.length) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex -space-x-1">
      {people.map((p, i) => (
        <span key={i} title={p.name} className="grid size-6 place-items-center rounded-full border-2 border-background text-[10px] font-semibold text-white"
          style={{ background: p.color || "#d33d44" }}>
          {p.initials || (p.name || "?").slice(0, 2).toUpperCase()}
        </span>
      ))}
    </span>
  );
}

const PRIORITY_DOT: Record<string, string> = { urgent: "bg-red-500", high: "bg-orange-500", medium: "bg-amber-400", low: "bg-sky-500" };
const nfTokens = new Intl.NumberFormat("da-DK", { notation: "compact", maximumFractionDigits: 1 });
const nfKr = new Intl.NumberFormat("da-DK", { style: "currency", currency: "DKK", maximumFractionDigits: 0 });
const USAGE_DAYS = 30;

/** Use per project over the last 30 days: Multica's agent usage records (same query and cache as the
 *  Capex page) plus manual Capex posts tied to the project, such as its Claude Code sessions.
 *  Tokens = input + output; kroner are a list-price estimate. */
function useProjectUsage(rows: Row[], manual: CapexManual[]) {
  const workspace = useCurrentWorkspace();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const ids = rows.map((r) => r.multica_project).filter((x): x is string => !!x);
  const res = useQueries({
    queries: ids.map((pid) => ({
      queryKey: ["capex-usage", workspace?.id, pid, tz],
      enabled: !!workspace?.id,
      staleTime: 5 * 60_000,
      queryFn: () => api.getDashboardUsageDaily({ days: 365, project_id: pid, tz }),
    })),
  });
  return useMemo(() => {
    const to = usageToday();
    const from = daysBefore(to, USAGE_DAYS - 1);
    const out = new Map<string, { tokens: number; usd: number; approx: boolean }>();
    ids.forEach((pid, i) => {
      const data = res[i]?.data as DashboardUsageDaily[] | undefined;
      const u = (data ?? []).filter((d) => d.date >= from && d.date <= to).reduce((a, d) => ({ ...a, tokens: a.tokens + d.input_tokens + d.output_tokens, usd: a.usd + estimateCost(d) }), { tokens: 0, usd: 0, approx: false });
      manual.filter((m) => m.project_id === pid).forEach((m) => {
        const extra = usageTotal(m, from, to); u.tokens += extra.tokens; u.usd += extra.usd; u.approx ||= extra.approx;
      });
      out.set(pid, u);
    });
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(","), res.map((q) => q.dataUpdatedAt).join(","), manual]);
}

/** The project list: one table, so every status group shares the same columns. */
export function Overview({ rows, open, sort = "status" }: { rows: Row[]; open: (id: string) => void; sort?: ProjectSort }) {
  // «Seneste aktivitet» is one list across every status, newest first; each row shows its status.
  const flat = sort !== "status";
  const groups = flat ? [{ s: "", items: rows.toSorted(sort === "number" ? byNumber : byActivity) }] : STATUS_ORDER.map((s) => ({ s, items: rows.filter((r) => r.status === s) })).concat(
    [{ s: "andet", items: rows.filter((r) => !STATUS_ORDER.includes(r.status)) }],
  ).filter((g) => g.items.length);
  const [closed, setClosed] = useState<Record<string, boolean>>({ closed: true });
  const capex = useCapex();
  const usage = useProjectUsage(rows, capex.data?.manual ?? []);
  const rate = capex.data?.usd_dkk ?? 6.9;
  const max = Math.max(1, ...[...usage.values()].map((u) => u.tokens));
  const hasUsage = rows.some((r) => r.multica_project);
  const th = "px-3 py-2 text-center font-medium";
  return (
    <div className="overflow-x-auto rounded-lg border">
      {capex.error && <p role="alert" className="p-3 text-sm text-destructive">Forbrugsposter kunne ikke hentes: {capex.error.message}</p>}
      <table className="w-full min-w-[1040px] table-fixed text-sm">
        <colgroup>
          <col className="w-[6%]" /><col className="w-[17%]" /><col className="w-[8%]" /><col className="w-[11%]" />{hasUsage && <col className="w-[14%]" />}
          <col className="w-[10%]" /><col className="w-[8%]" /><col className="w-[9%]" /><col className="w-[7%]" /><col className="w-[5%]" /><col className="w-[5%]" />
        </colgroup>
        <thead className="sticky top-0 z-10 bg-background text-xs text-muted-foreground">
          <tr className="divide-x border-b">
            <th className="px-3 py-2 text-left font-medium" title="Projektnummer: Capex-nummer og løbenummer">Nr.</th>
            <th className="px-3 py-2 text-left font-medium">Projekt</th><th className={th}>Ansvarlig</th><th className={th}>Capex</th>
            {hasUsage && <th className={th} title="Agenternes tokens (input og output) plus manuelle Capex-poster på projektet, fx Claude Code, og anslået pris til listepris">Forbrug · {USAGE_DAYS} dage</th>}
            <th className={th} title="Seneste kommentar, agentkørsel eller ændring på et af projektets issues">Aktivitet</th>
            <th className={th}>Deadline</th><th className={th}>Prioritet</th>
            <th className={th} title="WOF Score">💡 WOF</th>
            <th className={th} title="CV Score (Commercial value)">CV</th>
            <th className={th} title="SW Score (Smarter Work)">SW</th>
          </tr>
        </thead>
        {groups.map(({ s, items }) => (
          <tbody key={s}>
            {!flat && <tr className="border-b bg-muted/40">
              <td colSpan={hasUsage ? 11 : 10} className="px-3 py-1.5">
                <button type="button" onClick={() => setClosed((c) => ({ ...c, [s]: !c[s] }))} aria-expanded={!closed[s]}
                  className="flex items-center gap-2.5 text-sm">
                  <span className="w-3 text-muted-foreground">{closed[s] ? "▸" : "▾"}</span>
                  <StatusPill status={s} color={items[0]?.status_color} />
                  <span className="text-xs text-muted-foreground">{items.length}</span>
                </button>
              </td>
            </tr>}
            {(flat || !closed[s]) && items.map((r) => {
              const team = (r.fields.team as string[]) || [];
              const cx = capex.data?.items.find((c) => c.id === r.fields.capex_id);
              const u = r.multica_project ? usage.get(r.multica_project) : undefined;
              return (
                // A closed project is ghosted, as in the diagram above, and comes back on hover.
                <tr key={r.id} onClick={() => open(r.id)} data-closed={r.status === "closed" || undefined}
                  className={`cursor-pointer divide-x border-b text-center align-middle last:border-0 hover:bg-accent/50 ${r.status === "closed" ? "opacity-50 hover:opacity-100" : ""}`}>
                  <td className="px-3 py-2.5 text-left whitespace-nowrap tabular-nums text-muted-foreground">{r.number ?? "—"}</td>
                  <td className="px-3 py-2.5 text-left">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="w-3 shrink-0 text-[#CF022D]" title={r.hub ? "Har diamant og projekt-chat" : undefined}>{r.hub ? "◇" : ""}</span>
                      <button type="button" onClick={(e) => { e.stopPropagation(); open(r.id); }} className="truncate text-left font-medium hover:underline focus-visible:outline-2">
                        {r.name}
                      </button>
                      {r.demo && <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">demo</span>}
                      {r.subtasks > 0 && <span className="shrink-0 text-xs text-muted-foreground">↳ {r.subtasks}</span>}
                    </div>
                    {(flat || team.length > 0) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1 pl-[18px]">
                        {flat && <StatusPill status={r.status} color={r.status_color} />}
                        {team.map((t) => <span key={t} className="rounded border px-1.5 text-[11px] leading-5 text-muted-foreground">{t}</span>)}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5"><span className="flex justify-center"><Avatars people={r.assignees} /></span></td>
                  <td className="px-3 py-2.5">
                    {cx ? (
                      <span className="flex min-w-0 flex-col items-center" title={`${cx.number} · ${cx.description}`}>
                        <span className="font-medium tabular-nums">{cx.number}</span>
                        <span className="max-w-full truncate text-xs text-muted-foreground">{cx.description}</span>
                      </span>
                    ) : <span className="text-muted-foreground">—</span>}
                  </td>
                  {hasUsage && (
                    <td className="px-3 py-2.5">
                      {u && u.tokens > 0 ? (
                        <span className="flex flex-col gap-1" title={`${Math.round(u.tokens).toLocaleString("da-DK")} tokens · anslået ${nfKr.format(u.usd * rate)}${u.approx ? " · delvist fordelt ud fra månedstal" : ""}`}>
                          <span className="flex items-baseline justify-center gap-2 tabular-nums">
                            <span>{u.approx && "≈ "}{nfTokens.format(u.tokens)}</span>
                            <span className="text-xs text-muted-foreground">{nfKr.format(u.usd * rate)}</span>
                          </span>
                          <span className="h-1 rounded-full bg-muted">
                            <span className="block h-1 rounded-full bg-[#2D6CB5] dark:bg-[#3F7BC4]" style={{ width: `${Math.max(3, (u.tokens / max) * 100)}%` }} />
                          </span>
                        </span>
                      ) : <span className="text-muted-foreground">{r.multica_project && !u ? "…" : "—"}</span>}
                    </td>
                  )}
                  <td className="px-3 py-2.5 whitespace-nowrap tabular-nums text-muted-foreground" title={r.activity ? new Date(r.activity).toLocaleString("da-DK") : undefined}>
                    {r.activity ? ago(r.activity) : "—"}
                  </td>
                  <td className="px-3 py-2.5 tabular-nums">{date(r.due_date)}</td>
                  <td className="px-3 py-2.5">
                    {r.priority && r.priority !== "none" ? (
                      <span className="flex items-center justify-center gap-1.5 capitalize">
                        <span className={`size-2 rounded-full ${PRIORITY_DOT[r.priority] ?? "bg-muted-foreground"}`} aria-hidden="true" />{r.priority}
                      </span>
                    ) : <span className="text-muted-foreground">—</span>}
                  </td>
                  <td className="px-3 py-2.5 font-medium tabular-nums">{show(r.fields.wof)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{show(r.fields.cv)}</td>
                  <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{show(r.fields.sw)}</td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

const ISSUE_STATUS_COLOR: Record<string, string> = {
  backlog: "#87909e", todo: "#87909e", in_progress: "#1090e0", in_review: "#5f55ee", done: "#2f9e44", blocked: "#d33d44", cancelled: "#adb5bd",
};
// Calendar days, not 24-hour blocks: 01:00 today is «i dag», not «i går». Today and yesterday
// carry the time, so a list ordered by activity reads in order.
export const ago = (iso: string, now = new Date()) => {
  const t = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const d = Math.round((day(now) - day(t)) / 86_400_000);
  const hm = t.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" });
  return d <= 0 ? `i dag ${hm}` : d === 1 ? `i går ${hm}` : `${d} dage siden`;
};
const lastActivity = (i: Issue) => i.last_activity_at ?? i.updated_at;

/** Every issue in the project, live from Multica — newest activity first. Opus notes, agent tasks
 *  and anything created from the project all land here, so this is the project's history. */
export function History({ projectId, agentName }: { projectId: string; agentName: (id: string | null) => string }) {
  const p = useWorkspacePaths();
  const me = useAuthStore((s) => s.user?.id ?? null);
  const { data, isLoading, error } = useQuery({
    queryKey: ["portfolio", "project-issues", projectId],
    // Same as the project list's activity: nothing invalidates this on new comments or runs.
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const all: Issue[] = [];
      for (let offset = 0; offset < 500; offset += 100) {
        const res = await api.listIssues({ project_id: projectId, limit: 100, offset });
        all.push(...res.issues);
        if (res.issues.length < 100 || all.length >= res.total) break;
      }
      // updated_at also moves on metadata writes from the syncs; last_activity_at is real work.
      return all.sort((a, b) => (lastActivity(b) ?? "").localeCompare(lastActivity(a) ?? ""));
    },
  });
  const [all, setAll] = useState(false);
  if (isLoading) return <div className="h-24 animate-pulse rounded-lg bg-muted" aria-label="Henter historik" />;
  if (error) return <p className="text-sm text-muted-foreground">Kunne ikke hente projektets issues.</p>;
  const issues = data ?? [];
  if (!issues.length) return <p className="text-sm text-muted-foreground">Ingen issues i projektet endnu.</p>;
  const counts = issues.reduce<Record<string, number>>((m, i) => ((m[i.status] = (m[i.status] ?? 0) + 1), m), {});
  const shown = all ? issues : issues.slice(0, 15);
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        {issues.length} issues · {Object.entries(counts).map(([k, v]) => `${v} ${k.replace("_", " ")}`).join(" · ")}
      </p>
      <ol className="divide-y rounded-lg border">
        {shown.map((i) => (
          <li key={i.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-3 px-3 py-2 text-sm">
            <span className="size-2 rounded-full" style={{ background: ISSUE_STATUS_COLOR[i.status] ?? "#87909e" }} title={i.status_name ?? i.status} />
            <div className="min-w-0">
              <AppLink href={p.issueDetail(issueRouteRef(i))} className="block truncate font-medium hover:underline">
                <span className="mr-2 font-mono text-xs text-muted-foreground">{i.identifier}</span>{i.title}
              </AppLink>
              <span className="text-xs text-muted-foreground">
                {i.status_name ?? i.status.replace("_", " ")}
                {i.assignee_id && ` · ${i.assignee_type === "agent" ? agentName(i.assignee_id) : i.assignee_id === me ? "dig" : "medlem"}`}
              </span>
            </div>
            <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{lastActivity(i) ? ago(lastActivity(i)) : ""}</span>
          </li>
        ))}
      </ol>
      {issues.length > 15 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="self-start text-sm text-muted-foreground hover:text-foreground">
          {all ? "Vis færre" : `Vis alle ${issues.length}`}
        </button>
      )}
    </div>
  );
}

/** Create an issue in the project and hand it to an agent. It lands in the history below at once. */
export function NewTask({ projectId, projectName, agents }: { projectId: string; projectName: string; agents: Agent[] }) {
  const workspace = useCurrentWorkspace();
  const p = useWorkspacePaths();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [agentId, setAgentId] = useState("");
  const [startNow, setStartNow] = useState(true);
  const [images, setImages] = useState<File[]>([]);
  const [documents, setDocuments] = useState<File[]>([]);
  const [created, setCreated] = useState<Issue | null>(null);
  const choosable = agents.filter((a) => !a.archived_at).sort((a, b) => a.name.localeCompare(b.name, "da"));
  const agent = choosable.find((a) => a.id === agentId);
  const create = useMutation({
    mutationFn: async () => {
      // Images go up first, then sit on the issue and inline in its description for the agent to see.
      const attachments = await uploadProjectFiles(images, (file) => api.uploadFile(file));
      const documentAttachments = await uploadProjectFiles(documents, (file) => api.uploadFile(file));
      const body = [description.trim(), ...attachments.map((a) => `![${a.filename}](${a.url})`)].filter(Boolean).join("\n\n");
      return api.createIssue({
        title: title.trim(),
        description: body || undefined,
        project_id: projectId,
        status: agentId && startNow ? "todo" : "backlog",
        ...(agentId ? { assignee_type: "agent" as const, assignee_id: agentId } : {}),
        ...([...attachments, ...documentAttachments].length
          ? { attachment_ids: [...attachments, ...documentAttachments].map((a) => a.id) }
          : {}),
      });
    },
    onSuccess: (issue) => {
      setCreated(issue);
      setTitle("");
      setDescription("");
      setImages([]);
      setDocuments([]);
      qc.invalidateQueries({ queryKey: ["portfolio", "project-issues", projectId] });
      if (workspace?.id) qc.invalidateQueries({ queryKey: issueKeys.all(workspace.id) });
    },
  });

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => { setOpen(true); setCreated(null); }}
          className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">+ Ny opgave</button>
        {created && (
          <span className="text-sm text-muted-foreground">
            Oprettet:{" "}
            <AppLink href={p.issueDetail(issueRouteRef(created))} className="font-medium text-foreground underline underline-offset-4">
              {created.identifier} {created.title}
            </AppLink>
          </span>
        )}
      </div>
    );
  }
  return (
    <form
      className="flex flex-col gap-3 rounded-lg border p-4"
      onSubmit={(e) => { e.preventDefault(); if (title.trim()) create.mutate(undefined, { onSuccess: () => setOpen(false) }); }}
    >
      <div className="text-sm font-medium">Ny opgave i {projectName}</div>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Titel</span>
        <input id="portfolio-task-title" required value={title} onChange={(e) => setTitle(e.target.value)}
          className="rounded-md border bg-background px-2 py-1.5" placeholder="Hvad skal der gøres?" autoFocus />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Beskrivelse</span>
        <textarea id="portfolio-task-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={4}
          onPaste={pasteImages(setImages)}
          className="rounded-md border bg-background px-2 py-1.5" placeholder="Baggrund, hvad er færdigt, hvad skal undgås …" />
      </label>
      <ImagePicker id="portfolio-task-images" images={images} setImages={setImages} />
      <DocumentPicker id="portfolio-task-documents" documents={documents} setDocuments={setDocuments} />
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">Agent</span>
        <select id="portfolio-task-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)} className="rounded-md border bg-background px-2 py-1.5">
          <option value="">Ingen — gem kun opgaven</option>
          {choosable.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        {agent?.description && <span className="text-xs text-muted-foreground">{agent.description}</span>}
      </label>
      {agentId && (
        <label className="flex items-center gap-2 text-sm">
          <input id="portfolio-task-start" type="checkbox" checked={startNow} onChange={(e) => setStartNow(e.target.checked)} />
          Start agenten nu
          <span className="text-xs text-muted-foreground">— ellers parkeres den i backlog, til du flytter den til todo</span>
        </label>
      )}
      {create.error && <p className="text-sm text-[#CF022D]">Kunne ikke oprette opgaven: {(create.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!title.trim() || create.isPending}
          className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50">
          {create.isPending ? "Opretter …" : agentId && startNow ? `Opret og start ${agent?.name ?? "agent"}` : "Opret opgave"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md border px-3 py-1.5 text-sm">Annullér</button>
      </div>
    </form>
  );
}

/** Copy a ClickUp project into Multica: project + intake issue from its fields. ClickUp is only
 *  read — nothing is written back. Afterwards the Multica project replaces the ClickUp row. */
export function MoveToMultica({ row, onMoved }: { row: Row; onMoved: (projectId: string) => void }) {
  const me = useAuthStore((s) => s.user?.id ?? null);
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const move = useMutation({
    mutationFn: async () => {
      const f = row.fields;
      const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
      const list = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v ? String(v) : "");
      const priority = ({ urgent: "urgent", high: "high", normal: "medium", low: "low" } as const)[row.priority as "urgent" | "high" | "normal" | "low"] ?? "none";
      const project = await api.createProject({
        title: row.name, description: row.description || undefined, status: PF_TO_PROJECT[row.status] ?? "planned", priority,
        start_date: row.start_date ?? undefined, due_date: row.due_date ?? undefined,
        ...(me ? { lead_type: "member" as const, lead_id: me } : {}),
      });
      const intake = await api.createIssue({
        title: `Intake — ${row.name}`, project_id: project.id, status: "done",
        description: `Flyttet fra ClickUp ${new Date().toLocaleDateString("da-DK")}: ${row.url ?? row.id}\n\nPortfolio-felter ligger som metadata (pf_*). ClickUp er ikke ændret.`,
      });
      const meta: Record<string, IssueMetadataValue | null> = {
        pf_intake: true, pf_status: row.status, pf_clickup_id: row.id, pf_clickup_url: row.url ?? "",
        pf_tshirt_size: num(f.tshirt_size), pf_smarter_work: num(f.smarter_work), pf_commercial_value: num(f.commercial_value),
        pf_urgency: num(f.urgency), pf_team: list(f.team), pf_activation_channel: list(f.activation_channel),
        pf_manual_handling_time: num(f.manual_handling_time), pf_saved_time: num(f.saved_time),
        pf_trigger_type: list(f.trigger_type), pf_success_metrics: list(f.success_metrics),
      };
      for (const [k, v] of Object.entries(meta)) {
        if (v !== null && v !== "" && !(typeof v === "number" && Number.isNaN(v))) await api.setIssueMetadataKey(intake.id, k, v);
      }
      return project.id;
    },
    onSuccess: (projectId) => { qc.invalidateQueries({ queryKey: ["portfolio"] }); onMoved(projectId); },
  });
  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">
        Flyt til Multica
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-4 text-sm">
      <p>
        Opret <strong>{row.name}</strong> som Multica-projekt med felter, beskrivelse og datoer fra ClickUp? Derefter kan du oprette
        opgaver til agenter og redigere felterne her. <strong>ClickUp ændres ikke</strong> — luk eller arkivér opgaven dér selv, hvis den ikke
        skal bruges mere.
      </p>
      {move.error && <p className="text-[#CF022D]">Kunne ikke flytte: {(move.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => move.mutate()} disabled={move.isPending}
          className="rounded-md bg-foreground px-3 py-1.5 font-medium text-background disabled:opacity-50">
          {move.isPending ? "Flytter …" : "Ja, flyt til Multica"}
        </button>
        <button type="button" onClick={() => setConfirming(false)} className="rounded-md border px-3 py-1.5">Annullér</button>
      </div>
    </div>
  );
}

/** Opens the chat composing a new Projekt-chat conversation with the project as its context.
 *  Multica passes that project to the agent as Project Context, so it knows what is being asked about.
 *  The conversation is only created when the first message is sent. */
export function ProjectChatButton({ agentId, projectId }: { agentId: string; projectId: string | null }) {
  const p = useWorkspacePaths();
  const href = `${p.chatWithAgent(agentId)}${projectId ? `&project=${encodeURIComponent(projectId)}` : ""}`;
  return <AppLink href={href} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">Chat med projektet →</AppLink>;
}

/** Someone in the project who is not in the diamond, with a title the owner chooses.
 *  Drawn to the right of the diamond; no status, reminders or account link. */
export interface Stakeholder { name: string; title?: string }
export interface DiaSpec {
  slug: string; name: string; aliases: string[]; archived?: boolean;
  roles: Record<RoleCode, { person: string | null; confirmed?: boolean; email?: string }>;
  stakeholders?: Stakeholder[];
  /** The project lead (MATA-286): one per project, owns it and keeps it and its diamond current.
   *  Not a diamond role; only admins appoint or remove them. */
  project_lead?: ProjectLead | null;
}
export interface ProjectLead { person: string | null; email?: string }
const ROLE_CODES: RoleCode[] = ["bo", "po", "plo", "to"];
const MAX_STAKEHOLDERS = 12; // sync_diamonds.py draws at most this many beside the diamond
const slugify = (x: string) =>
  x.toLowerCase().replace(/æ/g, "ae").replace(/ø/g, "oe").replace(/å/g, "aa")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 41);
export function parseSpec(raw: unknown): DiaSpec | null {
  if (typeof raw !== "string") return null;
  try {
    const d = JSON.parse(raw);
    return d && typeof d === "object" && d.roles ? (d as DiaSpec) : null;
  } catch {
    return null;
  }
}

/** The spec with a person renamed in each of their roles and among the stakeholders (Team page).
 *  With a login, the role carries it and the name it moves from. Renamed onto a stakeholder who is
 *  already there, the two become one, keeping a title if only one of them had it. */
export function renameInSpec(spec: DiaSpec, from: string, to: string, email: string | null): DiaSpec {
  const out: DiaSpec = JSON.parse(JSON.stringify(spec));
  ROLE_CODES.forEach((r) => {
    const v = out.roles[r];
    if (v?.person === from) {
      v.person = to;
      if (email) Object.assign(v, { email, rename_from: from });
    }
  });
  const old = out.stakeholders?.find((x) => x.name === from);
  if (out.stakeholders && old) {
    const target = out.stakeholders.find((x) => x.name === to);
    out.stakeholders = target
      ? out.stakeholders.filter((x) => x !== old).map((x) => (x === target && !x.title && old.title ? { ...x, title: old.title } : x))
      : out.stakeholders.map((x) => (x === old ? { ...x, name: to } : x));
  }
  return out;
}

/** Opret diamant / Ret diamant. The diamond is saved at once in Multica, as `dia_spec` on the
 *  project's intake issue; sync_diamonds.py on the Mac applies it to roster.json and the hub within
 *  a minute. The page shows the saved roles straight away and the sync state until it lands.
 *  access (MATA-286): admins and the project lead change everything, but only admins the project
 *  lead; the Product Owner only the stakeholders, sent on the saved diamond unchanged otherwise. */
export function CreateDiamond({ row, people, rows, mode = "create", access = "admin" }: {
  row: Row; people: string[]; rows: Row[]; mode?: "create" | "roles"; access?: "admin" | "lead" | "po";
}) {
  const editing = mode === "roles";
  const admin = useIsAdmin();
  const rolesLocked = editing && access === "po";
  const savedLead = editing ? row.dia_spec?.project_lead ?? null : null;
  const initialLead = () => ({ person: savedLead?.person ?? "", email: savedLead?.email ?? "" });
  const [lead, setLead] = useState(initialLead);
  const workspace = useCurrentWorkspace();
  const qc = useQueryClient();
  const { data: members } = useQuery({ ...memberListOptions(workspace?.id ?? ""), enabled: !!workspace?.id });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(row.name);
  const [aliases, setAliases] = useState("");
  const current = (r: RoleCode) => (editing ? row.dia_spec?.roles[r]?.person ?? row.diamond?.[r]?.person ?? "" : "");
  const initial = () => Object.fromEntries(ROLE_CODES.map((r) => [r, { person: current(r), email: "" }])) as
    Record<RoleCode, { person: string; email: string }>;
  // Which roles hold a person who is not confirmed yet; any role can be marked.
  const wasUnconfirmed = () => Object.fromEntries(ROLE_CODES.map((r) => [r, editing &&
    (row.dia_spec?.roles[r]?.confirmed === false || (!row.dia_spec && row.diamond?.[r]?.confirmed === false))])) as Record<RoleCode, boolean>;
  const [roles, setRoles] = useState(initial);
  const [unconfirmed, setUnconfirmed] = useState(wasUnconfirmed);
  const savedStakeholders = editing ? row.dia_spec?.stakeholders ?? [] : [];
  const [stakeholders, setStakeholders] = useState<{ name: string; title: string }[]>([]);
  const cleanStakeholders: Stakeholder[] = stakeholders.map((x) => ({ name: x.name.trim(), title: x.title.trim() }))
    .filter((x) => x.name || x.title).map((x) => (x.title ? x : { name: x.name }));
  const setStakeholder = (i: number, k: "name" | "title", v: string) =>
    setStakeholders((xs) => xs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const slug = editing ? row.dia_spec?.slug ?? row.hub ?? "" : slugify(name);
  // Roster names win: a Multica member whose name looks like someone already in a diamond
  // ("Daniel Laursen" vs "Daniel") is not suggested, so one person keeps one name everywhere.
  const similar = (v: string) => {
    const x = v.trim();
    if (!x || people.includes(x)) return null;
    return similarName(x, people);
  };
  const names = Array.from(new Set([...people, ...(members ?? []).map((m) => m.name).filter((n) => !similar(n))]))
    .sort((a, b) => a.localeCompare(b, "da"));
  const setRole = (r: RoleCode, k: "person" | "email", v: string) =>
    setRoles((x) => {
      const next = { ...x[r], [k]: v };
      if (k === "person" && !x[r].email) {
        const m = members?.find((mm) => mm.name.toLowerCase() === v.trim().toLowerCase());
        if (m) next.email = m.email;
      }
      return { ...x, [r]: next };
    });
  const filled = rolesLocked || ROLE_CODES.some((r) => roles[r].person.trim());
  const leadChanged = admin && (lead.person.trim() !== (savedLead?.person ?? "") ||
    lead.email.trim().toLowerCase() !== (savedLead?.email ?? "").toLowerCase());
  const leadSpec = (): ProjectLead | null => {
    if (!admin) return savedLead;
    const person = lead.person.trim();
    return person ? { person, ...(lead.email.trim() ? { email: lead.email.trim().toLowerCase() } : {}) } : null;
  };
  const stakeholdersChanged = cleanStakeholders.length !== savedStakeholders.length ||
    cleanStakeholders.some((x, i) => x.name !== savedStakeholders[i]?.name || (x.title ?? "") !== (savedStakeholders[i]?.title ?? ""));
  const listed = (xs: Stakeholder[]) => xs.map((x) => (x.title ? `${x.name} (${x.title})` : x.name)).join(", ") || "ingen";
  const changes = [...ROLE_CODES.filter((r) => roles[r].person.trim() !== current(r))
    .map((r) => `${ROLE_NAME[r]}: ${current(r) || "ingen"} → ${roles[r].person.trim() || "ingen"}`),
    ...(stakeholdersChanged ? [`Stakeholders: ${listed(savedStakeholders)} → ${listed(cleanStakeholders)}`] : []),
    ...(editing && lead.person.trim() !== (savedLead?.person ?? "") ? [`Projektleder: ${savedLead?.person || "ingen"} → ${lead.person.trim() || "ingen"}`] : [])];
  const anyChange = !editing || changes.length > 0 || leadChanged || ROLE_CODES.some((r) => unconfirmed[r] !== wasUnconfirmed()[r]) || ROLE_CODES.some((r) => roles[r].email.trim());
  // Checks the sync would refuse, shown before saving. The sync checks again.
  const slugTaken = !editing && rows.some((r) => r.id !== row.id && (r.hub === slug || r.dia_spec?.slug === slug));
  const nameTaken = !editing && rows.find((r) => r.id !== row.id && (r.hub || r.dia_spec) &&
    [r.dia_spec?.name, ...(r.dia_spec?.aliases ?? [])].some((n) => n && n.toLowerCase() === name.trim().toLowerCase()));
  const stakeholderNames = cleanStakeholders.map((x) => x.name.toLowerCase());
  const problem = slug.length < 2 ? "Navnet skal give en mappe på mindst to tegn."
    : cleanStakeholders.some((x) => !x.name) ? "En stakeholder har en titel men intet navn."
    : stakeholderNames.some((n, i) => stakeholderNames.indexOf(n) !== i) ? "En stakeholder står der to gange."
    : slugTaken ? `Mappen projects/${slug} er allerede brugt. Vælg et andet navn.`
    : nameTaken ? `«${name.trim()}» bruges allerede af ${nameTaken.name}. Opus-noter skal kunne skelne projekterne.` : null;

  const save = useMutation({
    mutationFn: async () => {
      if (rolesLocked && row.intake_issue && row.dia_spec) {
        const { stakeholders: _old, ...rest } = row.dia_spec;
        const only: DiaSpec = { ...rest, ...(cleanStakeholders.length ? { stakeholders: cleanStakeholders } : {}) };
        await api.setIssueMetadataKey(row.intake_issue, "dia_spec", JSON.stringify(only));
        return;
      }
      const projectLead = leadSpec();
      const spec: DiaSpec = {
        slug,
        name: editing ? row.dia_spec?.name ?? row.name : name.trim(),
        aliases: editing ? row.dia_spec?.aliases ?? [] : aliases.split(",").map((a) => a.trim()).filter(Boolean),
        roles: Object.fromEntries(ROLE_CODES.map((r) => [r, {
          person: roles[r].person.trim() || null, ...(roles[r].email.trim() ? { email: roles[r].email.trim().toLowerCase() } : {}),
          ...(unconfirmed[r] && roles[r].person.trim() ? { confirmed: false } : {}),
        }])) as DiaSpec["roles"],
        ...(cleanStakeholders.length ? { stakeholders: cleanStakeholders } : {}),
        ...(projectLead ? { project_lead: projectLead } : {}),
      };
      let intake = row.intake_issue ?? null;
      if (!intake) {
        intake = (await api.createIssue({ title: `Intake — ${row.name}`, project_id: row.multica_project ?? undefined, status: "done",
          description: "Portfolio-felter og diamant for projektet. Redigeres fra projektsiden i Multica." })).id;
        await api.setIssueMetadataKey(intake, "pf_intake", true);
      }
      await api.setIssueMetadataKey(intake, "dia_spec", JSON.stringify(spec));
    },
    onSuccess: () => {
      setOpen(false);
      qc.invalidateQueries({ queryKey: ["portfolio", "live"] });
    },
  });
  const input = "rounded-md border bg-background px-2 py-1.5";

  if (!open && editing) {
    return (
      <button type="button" onClick={() => {
        setRoles(initial()); setUnconfirmed(wasUnconfirmed()); setLead(initialLead());
        setStakeholders(savedStakeholders.map((x) => ({ name: x.name, title: x.title ?? "" }))); setOpen(true);
      }}
        className="self-start rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">Ret diamant</button>
    );
  }
  if (!open) {
    return (
      <div className="flex flex-col gap-2 rounded-md border border-dashed px-4 py-3 text-sm">
        <p className="text-muted-foreground">
          Projektet har ingen diamant. Med en diamant får Business Owner, Product Owner, Platform Owner og Technical Owner hver deres
          status, Opus-noter samles i en hub, og projekt-chatten kan svare om projektet.
        </p>
        <button type="button" onClick={() => setOpen(true)} className="self-start rounded-md border px-3 py-1.5 font-medium hover:bg-accent">
          <span className="mr-1.5 text-[#CF022D]">◇</span>Opret diamant
        </button>
      </div>
    );
  }
  return (
    <form className="flex flex-col gap-4 rounded-lg border p-4" onSubmit={(e) => { e.preventDefault(); if (filled && anyChange && !problem) save.mutate(); }}>
      <div className="text-sm font-medium"><span className="mr-1.5 text-[#CF022D]">◇</span>{editing ? `Ret diamant — ${row.name}` : "Opret diamant"}</div>
      {!editing && <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Navn i Opus-noter</span>
          <input id="dia-name" required value={name} onChange={(e) => setName(e.target.value)} className={input} />
          <span className="text-xs text-muted-foreground">Noter starter med «Projekt: {name.trim() || "…"}». Mappe: projects/{slug || "…"}</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Andre navne (komma-separeret)</span>
          <input id="dia-aliases" value={aliases} onChange={(e) => setAliases(e.target.value)} className={input} placeholder="Fx en forkortelse" />
        </label>
      </div>}
      <datalist id="dia-people">{names.map((n) => <option key={n} value={n} />)}</datalist>
      <div className="grid gap-3">
        {ROLE_CODES.map((r) => {
          const like = similar(roles[r].person);
          return (
          <div key={r} className="grid gap-2 sm:grid-cols-[10rem_1fr_1fr_auto] sm:items-center">
            <span className="text-sm text-muted-foreground">{ROLE_NAME[r]}</span>
            <input id={`dia-${r}`} list="dia-people" value={roles[r].person} onChange={(e) => setRole(r, "person", e.target.value)}
              className={input} placeholder="Navn — tom = ikke besat" aria-label={`${ROLE_NAME[r]}, navn`} disabled={rolesLocked} />
            <input id={`dia-${r}-email`} type="email" value={roles[r].email} onChange={(e) => setRole(r, "email", e.target.value)}
              className={input} placeholder="Email (valgfri)" aria-label={`${ROLE_NAME[r]}, email`} disabled={rolesLocked} />
            <label className="flex items-center gap-2 whitespace-nowrap text-sm text-muted-foreground">
              <input id={`dia-${r}-unconfirmed`} type="checkbox" checked={unconfirmed[r]} disabled={rolesLocked || !roles[r].person.trim()}
                onChange={(e) => setUnconfirmed((x) => ({ ...x, [r]: e.target.checked }))} />
              Skal bekræftes
            </label>
            {like && (
              <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-[#9a6700] sm:col-start-2 sm:col-end-5">
                Findes allerede som «{like}» i en anden diamant. Er det samme person, så brug samme navn — ellers bliver de to forskellige
                personer i status, «Mine projekter» og projekt-chatten.
                <button type="button" onClick={() => setRoles((x) => ({ ...x, [r]: { ...x[r], person: like } }))}
                  className="rounded border px-2 py-0.5 font-medium text-foreground hover:bg-accent">Brug «{like}»</button>
              </p>
            )}
          </div>
          );
        })}
      </div>
      {rolesLocked && <p className="text-xs text-muted-foreground">Som Product Owner kan du rette stakeholders. Rollerne retter projektlederen eller en admin.</p>}
      {admin ? (
        <div className="grid gap-2 sm:grid-cols-[10rem_1fr_1fr_auto] sm:items-center">
          <span className="text-sm text-muted-foreground">Projektleder</span>
          <input id="dia-pl" list="dia-people" value={lead.person} onChange={(e) => setLead((x) => ({ ...x, person: e.target.value }))}
            className={input} placeholder="Navn — tom = ingen" aria-label="Projektleder, navn" maxLength={80} />
          <input id="dia-pl-email" type="email" value={lead.email} onChange={(e) => setLead((x) => ({ ...x, email: e.target.value }))}
            className={input} placeholder="Email" aria-label="Projektleder, email" />
          <span className="text-xs text-muted-foreground sm:col-start-2 sm:col-end-5">
            Én projektleder pr. projekt, uden for diamanten. Ejer projektet, retter diamant og kontekst og får fredagens overblik.
            Email kobler login til rollen. Kun admins udpeger projektlederen.
          </span>
        </div>
      ) : savedLead?.person ? (
        <p className="text-sm"><span className="text-muted-foreground">Projektleder:</span> {savedLead.person} <span className="text-xs text-muted-foreground">(udpeges af en admin)</span></p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        En tom rolle dækkes af Platform Owner, indtil den er besat. «Skal bekræftes» markerer en person, der endnu ikke har sagt ja til rollen. Email kobler personens Multica-login til rollen, så projekt-chatten
        ved, hvem der spørger. Gemmes med det samme; hub og status følger med inden for et minut.
        {editing && " Tidligere noter bliver i hubben med den, der sagde dem; den nye person får sin egen status fra sin første note."}
      </p>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">Stakeholders uden for diamanten</legend>
        {stakeholders.map((x, i) => {
          const like = similar(x.name);
          return (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
            <input id={`dia-sh-${i}`} list="dia-people" value={x.name} onChange={(e) => setStakeholder(i, "name", e.target.value)}
              className={input} placeholder="Navn" aria-label={`Stakeholder ${i + 1}, navn`} maxLength={80} />
            <input id={`dia-sh-${i}-title`} value={x.title} onChange={(e) => setStakeholder(i, "title", e.target.value)}
              className={input} placeholder="Titel, fx Juridisk rådgiver (valgfri)" aria-label={`Stakeholder ${i + 1}, titel`} maxLength={80} />
            <button type="button" onClick={() => setStakeholders((xs) => xs.filter((_, j) => j !== i))}
              className="rounded-md border px-2 py-1.5 text-sm hover:bg-accent">Fjern</button>
            {like && (
              <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-[#9a6700] sm:col-span-3">
                Findes allerede som «{like}». Er det samme person, så brug samme navn, så et nyt navn på Team-siden følger med overalt.
                <button type="button" onClick={() => setStakeholder(i, "name", like)}
                  className="rounded border px-2 py-0.5 font-medium text-foreground hover:bg-accent">Brug «{like}»</button>
              </p>
            )}
          </div>
          );
        })}
        {stakeholders.length < MAX_STAKEHOLDERS && (
          <button type="button" onClick={() => setStakeholders((xs) => [...xs, { name: "", title: "" }])}
            className="self-start rounded-md border px-3 py-1.5 text-sm hover:bg-accent">+ Tilføj stakeholder</button>
        )}
        <p className="text-xs text-muted-foreground">
          Personer, der er med i projektet uden at have en rolle i diamanten. De står til højre for diamanten med den titel, du giver dem,
          men får ingen status og ingen fredagsrykker.
        </p>
      </fieldset>
      {editing && changes.length > 0 && <ul className="text-sm">{changes.map((c) => <li key={c}>{c}</li>)}</ul>}
      {problem && <p className="text-sm text-[#CF022D]">{problem}</p>}
      {save.error && <p className="text-sm text-[#CF022D]">Kunne ikke gemme: {(save.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!filled || !anyChange || !!problem || save.isPending}
          className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50">
          {save.isPending ? "Gemmer …" : editing ? "Gem" : "Opret diamant"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md border px-3 py-1.5 text-sm">Annullér</button>
      </div>
    </form>
  );
}

/** Where the diamond's last save stands on its way to roster.json and the hub. */
export function DiamondSyncState({ row }: { row: Row }) {
  if (row.dia_error) {
    return (
      <p role="alert" className="rounded-md border border-[#CF022D]/40 px-3 py-2 text-sm text-[#CF022D]">
        Diamanten er gemt i Multica, men kunne ikke synkroniseres: {row.dia_error} Ret den med «Ret diamant».
      </p>
    );
  }
  if (row.dia_pending) {
    return <p role="status" className="text-sm text-muted-foreground">Gemt. Synkroniseres til hub og status (op til et minut) …</p>;
  }
  return null;
}

const SUMMARY_AGENT_NAME = "Projekt-resumé";
const SHARE_LABEL = { none: "Ingen deling", summary: "Resumé", full: "Hele projektet" } as const;
type ShareMode = keyof typeof SHARE_LABEL;
const meta = (row: Row, k: string) => (typeof row.intake_meta?.[k] === "string" ? (row.intake_meta[k] as string) : null);
export function shareState(row: Row) {
  const raw = meta(row, "kh_share");
  let mode: ShareMode = "none";
  try { if (raw) mode = (JSON.parse(raw).mode as ShareMode) ?? "none"; } catch { /* unreadable: treated as none */ }
  const requested = meta(row, "kh_draft_requested");
  return {
    mode, summary: meta(row, "kh_summary") ?? "", draft: meta(row, "kh_summary_draft"),
    pending: !!raw && raw !== meta(row, "kh_synced"), error: meta(row, "kh_sync_error"),
    drafting: !!requested && requested !== meta(row, "kh_draft_for"),
  };
}

/** «Deling med Matas Intelligence»: the project's BO, PO or Platform Owner chooses none, an approved
 *  summary, or the whole hub. Saved on the intake issue; sync_diamonds.py writes projects/_shared/,
 *  the only place Matas Intelligence reads projects from, and checks the role again. */
export function KnowledgeShare({ row, me, agents }: { row: Row; me: string | null; agents: Agent[] }) {
  const email = useAuthStore((s) => s.user?.email ?? null);
  const qc = useQueryClient();
  const st = shareState(row);
  const roles = ROLE_CODES.filter((r) => r !== "to").map((r) => row.dia_spec?.roles[r]?.person ?? row.diamond?.[r]?.person ?? null);
  const canShare = !!me && roles.includes(me);
  const agent = agents.find((a) => !a.archived_at && a.name === SUMMARY_AGENT_NAME);
  const [choice, setChoice] = useState<ShareMode | null>(null);
  const [text, setText] = useState<string | null>(null);
  const mode = choice ?? st.mode;
  const body = text ?? (st.summary || st.draft || "");
  const intake = row.intake_issue;
  const refresh = () => qc.invalidateQueries({ queryKey: ["portfolio", "live"] });

  const save = useMutation({
    mutationFn: async (next: ShareMode) => {
      if (!intake || !email) throw new Error("Projektet mangler sit intake-issue eller dit login.");
      if (next === "summary") await api.setIssueMetadataKey(intake, "kh_summary", body.trim());
      const share = { mode: next, by: email.toLowerCase(), at: new Date().toISOString(), rev: Math.random().toString(36).slice(2, 10) };
      await api.setIssueMetadataKey(intake, "kh_share", JSON.stringify(share));
    },
    onSuccess: () => { setChoice(null); setText(null); refresh(); },
  });
  const draft = useMutation({
    mutationFn: async () => {
      if (!intake || !agent) throw new Error(`Agenten «${SUMMARY_AGENT_NAME}» findes ikke.`);
      const request = Math.random().toString(36).slice(2, 10);
      await api.createIssue({
        title: `Matas Intelligence-resumé — ${row.name}`, project_id: row.multica_project ?? undefined, status: "todo",
        assignee_type: "agent", assignee_id: agent.id, allow_duplicate: true,
        description: `Skriv et udkast til et resumé af **${row.name}**, som projektets ejer kan godkende og dele med Matas Intelligence.\n\nintake: ${intake}\nrequest: ${request}\n`,
      });
      await api.setIssueMetadataKey(intake, "kh_draft_requested", request);
    },
    onSuccess: () => { setText(null); refresh(); },
  });

  const btn = "rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent disabled:opacity-50";
  return (
    <section className="flex flex-col gap-3 rounded-lg border p-4" aria-labelledby="kh">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="kh" className="text-sm font-medium">Deling med Matas Intelligence</h3>
        <span className="text-sm text-muted-foreground">Nu: <strong className="text-foreground">{SHARE_LABEL[st.mode]}</strong></span>
      </div>
      <p className="text-xs text-muted-foreground">
        Projektets hub er kun for diamanten. Vælg, hvad resten af Matas må finde via Matas Intelligence: intet, et resumé du har godkendt,
        eller hele hubben.
      </p>
      {st.error && <p role="alert" className="text-sm text-[#CF022D]">Delingen kunne ikke gennemføres: {st.error}</p>}
      {st.pending && !st.error && <p role="status" className="text-sm text-muted-foreground">Gemt. Synkroniseres til Matas Intelligence (op til et minut) …</p>}
      {!canShare ? (
        <p className="text-sm text-muted-foreground">Kun projektets Business Owner, Product Owner eller Platform Owner kan ændre delingen.</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1 rounded-md border p-0.5 text-sm self-start" role="radiogroup" aria-label="Deling">
            {(Object.keys(SHARE_LABEL) as ShareMode[]).map((k) => (
              <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setChoice(k)}
                className={`rounded px-3 py-1 ${mode === k ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/60"}`}>
                {SHARE_LABEL[k]}
              </button>
            ))}
          </div>
          {mode === "summary" && (
            <div className="flex flex-col gap-2">
              <textarea id="kh-summary" rows={8} value={body} onChange={(e) => setText(e.target.value)}
                className="rounded-md border bg-background px-2 py-1.5 text-sm leading-relaxed"
                placeholder="Skriv resuméet selv, eller lad agenten lave et udkast ud fra hubben." />
              {st.drafting && <p role="status" className="text-sm text-muted-foreground">{SUMMARY_AGENT_NAME} skriver et udkast ud fra hubben …</p>}
              {st.draft && !st.summary && text === null && <p className="text-xs text-muted-foreground">Udkast fra {SUMMARY_AGENT_NAME}. Læs og ret det, før du godkender.</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} disabled={draft.isPending || st.drafting || !agent} onClick={() => draft.mutate()}>
                  {draft.isPending ? "Bestiller …" : st.draft ? "Lav nyt udkast" : "Lav udkast med agent"}
                </button>
                <button type="button" disabled={!body.trim() || save.isPending || (st.mode === "summary" && body.trim() === st.summary.trim())}
                  onClick={() => save.mutate("summary")}
                  className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50">
                  {save.isPending ? "Gemmer …" : "Godkend og del resumé"}
                </button>
              </div>
            </div>
          )}
          {mode === "full" && st.mode !== "full" && (
            <div className="flex flex-col gap-2 text-sm">
              <p>Alt i projektets hub — alle noter fra alle roller — bliver søgbart for alle i Matas via Matas Intelligence.</p>
              <button type="button" disabled={save.isPending} onClick={() => save.mutate("full")}
                className="self-start rounded-md bg-foreground px-3 py-1.5 font-medium text-background disabled:opacity-50">Del hele projektet</button>
            </div>
          )}
          {mode === "none" && st.mode !== "none" && (
            <button type="button" disabled={save.isPending} onClick={() => save.mutate("none")} className={`${btn} self-start`}>Stop deling</button>
          )}
          {(save.error || draft.error) && <p className="text-sm text-[#CF022D]">{((save.error || draft.error) as Error).message}</p>}
        </>
      )}
    </section>
  );
}

/** Save the diamond with a new archived flag; the sync moves the hub to or from _archive/. */
function useSetArchived(row: Row) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (archived: boolean) => {
      if (!row.intake_issue || !row.dia_spec) throw new Error("Projektet har ingen diamant gemt i Multica.");
      const { archived: _old, ...rest } = row.dia_spec;
      await api.setIssueMetadataKey(row.intake_issue, "dia_spec", JSON.stringify(archived ? { ...rest, archived: true } : rest));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["portfolio", "live"] }),
  });
}

/** «Arkivér diamant»: the project keeps its page and issues; the diamond, hub and sharing go out of use. */
export function ArchiveDiamond({ row }: { row: Row }) {
  const [confirming, setConfirming] = useState(false);
  const set = useSetArchived(row);
  if (!confirming) {
    return <button type="button" onClick={() => setConfirming(true)} className="rounded-md border px-3 py-1.5 text-sm hover:bg-accent">Arkivér diamant</button>;
  }
  return (
    <div className="flex basis-full flex-col gap-2 rounded-lg border p-4 text-sm">
      <p>
        Arkivér diamanten for <strong>{row.name}</strong>? Opus-noter til projektet bliver ikke længere sendt til hubben, rollerne får ingen
        status eller rykkere, projekt-chatten kender ikke projektet, og en deling med Matas Intelligence stopper. Hubben med alle noter gemmes i
        arkivet og kommer tilbage, hvis du genopretter diamanten. Projektet og dets opgaver i Multica bliver.
      </p>
      {set.error && <p className="text-[#CF022D]">{(set.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={set.isPending} onClick={() => set.mutate(true)}
          className="rounded-md bg-foreground px-3 py-1.5 font-medium text-background disabled:opacity-50">{set.isPending ? "Arkiverer …" : "Ja, arkivér"}</button>
        <button type="button" onClick={() => setConfirming(false)} className="rounded-md border px-3 py-1.5">Annullér</button>
      </div>
    </div>
  );
}

export function ArchivedDiamond({ row }: { row: Row }) {
  const set = useSetArchived(row);
  const admin = useIsAdmin();
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed px-4 py-3 text-sm">
      <p className="text-muted-foreground">
        Diamanten er arkiveret{row.dia_pending ? " (synkroniseres …)" : ""}. Hubben med noterne ligger i arkivet. Genopret den for at få roller,
        status og projekt-chat tilbage.
      </p>
      {row.dia_error && <p className="text-[#CF022D]">{row.dia_error}</p>}
      {set.error && <p className="text-[#CF022D]">{(set.error as Error).message}</p>}
      {admin ? (
        <button type="button" disabled={set.isPending} onClick={() => set.mutate(false)}
          className="self-start rounded-md border px-3 py-1.5 font-medium hover:bg-accent disabled:opacity-50">
          <span className="mr-1.5 text-[#CF022D]">◇</span>{set.isPending ? "Genopretter …" : "Genopret diamant"}
        </button>
      ) : <p className="text-xs text-muted-foreground">Kun workspace-admins kan genoprette diamanten.</p>}
    </div>
  );
}

const ORCHESTRATOR_NAME = "Orchestrator";
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** «Tilføj opdatering»: a written update from someone in the diamond goes the same way as an Opus
 *  note — Orchestrator, GDPR gate, Hub-skriver — so it is screened before it reaches the hub. */
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Keep the images among `files` that fit, up to the limit. */
function withImages(cur: File[], files: Iterable<File>): File[] {
  const ok = Array.from(files).filter((f) => f.type.startsWith("image/") && f.size <= MAX_IMAGE_BYTES);
  return [...cur, ...ok].slice(0, MAX_IMAGES);
}

/** Paste handler for a text field: a pasted screenshot becomes an image instead of text. */
function pasteImages(setImages: (fn: (cur: File[]) => File[]) => void) {
  return (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.some((f) => f.type.startsWith("image/"))) { e.preventDefault(); setImages((cur) => withImages(cur, files)); }
  };
}

/** Image field shared by «Ny opgave» and «Tilføj opdatering»: thumbnails, remove, add. */
function ImagePicker({ id, images, setImages, note }: { id: string; images: File[]; setImages: (fn: (cur: File[]) => File[]) => void; note?: string }) {
  const previews = useMemo(() => images.map((f) => URL.createObjectURL(f)), [images]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-muted-foreground">Billeder <span className="text-xs">(valgfrit · højst {MAX_IMAGES}, op til 10 MB hver · du kan også indsætte et skærmbillede i tekstfeltet)</span></span>
      <div className="flex flex-wrap items-center gap-2">
        {images.map((f, i) => (
          <span key={`${f.name}-${i}`} className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element -- a local blob preview; next/image cannot load it */}
            <img src={previews[i]} alt={f.name} className="size-20 rounded-md border object-cover" />
            <button type="button" onClick={() => setImages((cur) => cur.filter((_, j) => j !== i))} aria-label={`Fjern ${f.name}`}
              className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border bg-background text-xs hover:bg-accent">×</button>
          </span>
        ))}
        {images.length < MAX_IMAGES && (
          <label className="grid size-20 cursor-pointer place-items-center rounded-md border border-dashed text-xs text-muted-foreground hover:bg-accent">
            + Billede
            <input id={id} type="file" accept="image/*" multiple className="sr-only"
              onChange={(e) => { const files = e.target.files ?? []; setImages((cur) => withImages(cur, files)); e.target.value = ""; }} />
          </label>
        )}
      </div>
      {images.length > 0 && note && <span className="text-xs text-muted-foreground">{note}</span>}
    </div>
  );
}

/** Ordinary file attachments stay in Multica and are not interpreted as presentations. */
function DocumentPicker({ id, documents, setDocuments }: {
  id: string;
  documents: File[];
  setDocuments: React.Dispatch<React.SetStateAction<File[]>>;
}) {
  const [error, setError] = useState("");
  const pick = (files: Iterable<File>) => {
    const result = addProjectDocuments(documents, files);
    setDocuments(result.documents);
    setError(result.error);
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-muted-foreground">
        Dokumenter <span className="text-xs">(valgfrit · Excel, Word eller PDF · op til 100 MB pr. fil)</span>
      </span>
      {documents.length > 0 && (
        <div className="flex flex-col items-start gap-1.5">
          {documents.map((file, index) => (
            <span key={`${file.name}-${file.size}-${index}`} className="flex max-w-full items-center gap-2 rounded-md border px-2 py-1">
              <span className="truncate">{file.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{Math.max(1, Math.ceil(file.size / 1024 / 1024))} MB</span>
              <button type="button" onClick={() => setDocuments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                aria-label={`Fjern ${file.name}`} className="grid size-5 shrink-0 place-items-center rounded-full border bg-background text-xs hover:bg-accent">×</button>
            </span>
          ))}
        </div>
      )}
      <label className="w-fit cursor-pointer rounded-md border border-dashed px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent">
        + Dokument
        <input id={id} type="file" multiple className="sr-only" accept={DOCUMENT_ACCEPT}
          onChange={(event) => { pick(event.target.files ?? []); event.target.value = ""; }} />
      </label>
      {error && <span role="alert" className="text-xs text-[#CF022D]">{error}</span>}
    </div>
  );
}

const MAX_DECK_BYTES = 35 * 1024 * 1024;

/** Deck field for «Tilføj opdatering»: one .pptx or .pdf. The GDPR gate extracts it locally and
 *  screens it slide by slide; the file itself stays on the issue and never goes to the hub. */
function DeckPicker({ id, deck, setDeck }: { id: string; deck: File | null; setDeck: (f: File | null) => void }) {
  const [error, setError] = useState("");
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!/\.(pptx|pdf)$/i.test(f.name)) { setError("Kun PowerPoint (.pptx) eller PDF."); return; }
    if (f.size > MAX_DECK_BYTES) { setError(`${f.name} er over 35 MB.`); return; }
    setError(""); setDeck(f);
  };
  return (
    <div className="flex flex-col gap-2 text-sm">
      <span className="text-muted-foreground">Præsentation <span className="text-xs">(valgfrit · én .pptx eller .pdf, højst 60 slides og 35 MB · speaker notes kommer ikke med)</span></span>
      {deck ? (
        <span className="flex items-center gap-2">
          <span className="rounded-md border px-2 py-1">{deck.name} <span className="text-xs text-muted-foreground">· {Math.max(1, Math.round(deck.size / 1024 / 1024))} MB</span></span>
          <button type="button" onClick={() => setDeck(null)} aria-label={`Fjern ${deck.name}`}
            className="grid size-5 place-items-center rounded-full border bg-background text-xs hover:bg-accent">×</button>
        </span>
      ) : (
        <label className="w-fit cursor-pointer rounded-md border border-dashed px-3 py-1.5 text-xs text-muted-foreground hover:bg-accent">
          + Præsentation
          <input id={id} type="file" className="sr-only"
            accept=".pptx,.pdf,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
      )}
      {error && <span className="text-xs text-[#CF022D]">{error}</span>}
      {deck && <span className="text-xs text-muted-foreground">GDPR-gaten læser hver slide. Kunder, sundhed, HR og billeder af personer kommer ikke i hubben.</span>}
    </div>
  );
}

export function AddUpdate({ row, agents }: { row: Row; agents: Agent[] }) {
  const p = useWorkspacePaths();
  const qc = useQueryClient();
  const orchestrator = agents.find((a) => !a.archived_at && a.name === ORCHESTRATOR_NAME);
  const people = Array.from(new Set(ROLE_CODES.map((r) => row.dia_spec?.roles[r]?.person ?? row.diamond?.[r]?.person ?? null)
    .filter((x): x is string => !!x)));
  const roleOf = (n: string) => ROLE_CODES.filter((r) => (row.dia_spec?.roles[r]?.person ?? row.diamond?.[r]?.person) === n).map((r) => ROLE_NAME[r]).join(", ");
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState("");
  const [other, setOther] = useState("");
  const [day, setDay] = useState(today);
  const [text, setText] = useState("");
  const [images, setImages] = useState<File[]>([]);
  const [documents, setDocuments] = useState<File[]>([]);
  const [deck, setDeck] = useState<File | null>(null);
  const [sent, setSent] = useState<Issue | null>(null);
  const speaker = (who === "__other" ? other : who).trim();
  const projectName = row.dia_spec?.name ?? row.name;
  const send = useMutation({
    mutationFn: async () => {
      if (!orchestrator) throw new Error(`Agenten «${ORCHESTRATOR_NAME}» findes ikke.`);
      // Images go up first and ride along on the issue; the GDPR gate decides whether each may reach the hub.
      const attachments = await uploadProjectFiles(images, (file) => api.uploadFile(file));
      // Generic documents remain ordinary Multica attachments. Only `deck` gets note_deck metadata.
      const documentAttachments = await uploadProjectFiles(documents, (file) => api.uploadFile(file));
      // So does the deck; the gate extracts it on the Mac and releases slide by slide.
      const deckFile = deck ? (await uploadProjectFiles([deck], (file) => api.uploadFile(file)))[0] : null;
      const issue = await api.createIssue({
        title: `Opdatering: ${numbered({ name: projectName, number: row.number })} — ${speaker}, ${day}`, project_id: row.multica_project ?? undefined, status: "backlog",
        assignee_type: "agent", assignee_id: orchestrator.id, allow_duplicate: true,
        attachment_ids: [...attachments, ...documentAttachments, ...(deckFile ? [deckFile] : [])].map((a) => a.id),
        description: `Projekt: ${projectName} · Taler: ${speaker} · Dato: ${day}\n\n${text.trim()}\n`
          + (attachments.length ? `\nBilleder: ${attachments.length} vedhæftet. GDPR-gaten afgør, om de må komme i hubben.\n` : "")
          + (documentAttachments.length ? `\nDokumentbilag: ${documentAttachments.map((file) => file.filename).join(", ")}. Bilagene må ikke læses eller publiceres i hubben.\n` : "")
          + (deckFile ? `\nPræsentation: ${deckFile.filename} vedhæftet. GDPR-gaten afgør slide for slide, hvad der må komme i hubben.\n` : ""),
      });
      // The same markers an Opus note carries, set before the run starts.
      await api.setIssueMetadataKey(issue.id, "intake_source", "opus_mcp");
      await api.setIssueMetadataKey(issue.id, "gdpr_review_only", true);
      await api.setIssueMetadataKey(issue.id, "intake_request_id", crypto.randomUUID());
      await api.setIssueMetadataKey(issue.id, "note_source", "project_page");
      if (attachments.length) await api.setIssueMetadataKey(issue.id, "note_images", attachments.length);
      if (deckFile) await api.setIssueMetadataKey(issue.id, "note_deck", deckFile.filename);
      await api.updateIssue(issue.id, { status: "todo" });
      return issue;
    },
    onSuccess: (issue) => {
      setSent(issue); setOpen(false); setText(""); setImages([]); setDocuments([]); setDeck(null); setWho(""); setOther(""); setDay(today());
      if (row.multica_project) qc.invalidateQueries({ queryKey: ["portfolio", "project-issues", row.multica_project] });
    },
  });
  const input = "rounded-md border bg-background px-2 py-1.5";
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => { setOpen(true); setSent(null); }} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">
          + Tilføj opdatering
        </button>
        {sent && (
          <span className="text-sm text-muted-foreground">
            <AppLink href={p.issueDetail(issueRouteRef(sent))} className="font-medium text-foreground underline underline-offset-4">{sent.identifier}</AppLink>{" "}
            screenes af GDPR-gaten og lægges i hubben om et par minutter.
          </span>
        )}
      </div>
    );
  }
  return (
    <form className="flex flex-col gap-3 rounded-lg border p-4" onSubmit={(e) => { e.preventDefault(); if (speaker && (text.trim() || deck || documents.length)) send.mutate(); }}>
      <div className="text-sm font-medium">Tilføj opdatering til {projectName}</div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Hvem kom opdateringen fra?</span>
          <select id="upd-who" required value={who} onChange={(e) => setWho(e.target.value)} className={input}>
            <option value="">Vælg …</option>
            {people.map((n) => <option key={n} value={n}>{n} ({roleOf(n)})</option>)}
            <option value="__other">En anden</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">Hvornår fik du den?</span>
          <input id="upd-day" type="date" required value={day} max={today()} onChange={(e) => setDay(e.target.value)} className={input} />
        </label>
        {who === "__other" && (
          <label className="flex flex-col gap-1 text-sm sm:col-span-2">
            <span className="text-muted-foreground">Navn</span>
            <input id="upd-other" value={other} onChange={(e) => setOther(e.target.value)} className={input} />
            <span className="text-xs text-muted-foreground">Uden for diamanten: noten kommer i hubben, men tæller ikke som en rolles opdatering.</span>
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="text-muted-foreground">Opdateringen</span>
          <textarea id="upd-text" required={!deck && documents.length === 0} rows={8} value={text} onChange={(e) => setText(e.target.value)} className={input}
            onPaste={pasteImages(setImages)}
            placeholder="Indsæt mailen eller skriv, hvad du fik at vide. Den screenes af GDPR-gaten, før noget kommer i hubben." />
        </label>
        <div className="sm:col-span-2">
          <ImagePicker id="upd-images" images={images} setImages={setImages}
            note="GDPR-gaten ser også billederne. Viser et billede personer eller persondata, kommer det ikke i hubben." />
        </div>
        <div className="sm:col-span-2">
          <DocumentPicker id="upd-documents" documents={documents} setDocuments={setDocuments} />
          {documents.length > 0 && <span className="text-xs text-muted-foreground">Dokumenterne gemmes kun som bilag i Multica og sendes ikke til præsentationsudtræk eller hubben.</span>}
        </div>
        <div className="sm:col-span-2">
          <DeckPicker id="upd-deck" deck={deck} setDeck={setDeck} />
        </div>
      </div>
      {send.error && <p className="text-sm text-[#CF022D]">Kunne ikke sende: {(send.error as Error).message}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={!speaker || (!text.trim() && !deck && documents.length === 0) || !day || send.isPending}
          className="rounded-md bg-foreground px-3 py-1.5 text-sm font-medium text-background disabled:opacity-50">
          {send.isPending ? "Sender …" : "Send til hubben"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-md border px-3 py-1.5 text-sm">Annullér</button>
      </div>
    </form>
  );
}

/** Oversigt-fanen: projektets data, beskrivelse, opgaver og historik. */
export function OverviewTab({ row, chatAgentId, agentName, agents, project, onMoved, openDiamond, editing, setEditing, people, rows, me }: {
  row: Row; chatAgentId: string | null; agentName: (id: string | null) => string; agents: Agent[]; project: Project | null;
  onMoved: (projectId: string) => void; openDiamond: (() => void) | null; editing: boolean; setEditing: (v: boolean) => void; people: string[]; rows: Row[]; me: string | null;
}) {
  return (
    <div className="flex flex-col gap-6">
      {editing && row.multica_project && (
        <ProjectForm mode="edit" row={row} project={project} onCancel={() => setEditing(false)} onDone={() => setEditing(false)} />
      )}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr_max-content_1fr]">
        <dt className="text-muted-foreground">Status</dt><dd><StatusPill status={row.status} color={row.status_color} /></dd>
        {row.source !== "clickup" && <>
          <dt className="text-muted-foreground" title="Capex-nummer og løbenummer. Tildeles, når projektet får et Capex, og ændres aldrig.">Projektnummer</dt>
          <dd className="tabular-nums">{row.number ?? <span className="text-muted-foreground">— (intet Capex)</span>}</dd>
        </>}
        <dt className="text-muted-foreground">Ansvarlig</dt>
        <dd className="flex items-center gap-2"><Avatars people={row.assignees} />{row.assignees.map((a) => a.name).filter(Boolean).join(", ")}</dd>
        <dt className="text-muted-foreground">Datoer</dt><dd>{date(row.start_date)} → {date(row.due_date)}</dd>
        <dt className="text-muted-foreground">Priority</dt><dd className="capitalize">{show(row.priority)}</dd>
        <dt className="text-muted-foreground">Team</dt><dd>{show(row.fields.team)}</dd>
        <dt className="text-muted-foreground">Kilde</dt>
        <dd>
          {row.source === "clickup" ? "ClickUp (kun læsning)" : "Multica"}
          {row.url && <>{row.source !== "clickup" && " · flyttet fra "}<a href={row.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">{row.source === "clickup" ? " · Åbn i ClickUp" : "ClickUp"}</a></>}
          {row.hub && ` · ${row.notes ?? 0} Opus-noter`}
        </dd>
      </dl>

      {row.description && <p className="max-w-[75ch] whitespace-pre-line leading-relaxed">{row.description}</p>}

      {row.dia_archived && <ArchivedDiamond row={row} />}
      {(row.hub || row.dia_spec) && !row.dia_archived && (
        <div className="flex flex-wrap items-center gap-2">
          {openDiamond && (
            <button type="button" onClick={openDiamond} className="rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent">
              <span className="mr-1.5 text-[#CF022D]">◇</span>Se diamanten
            </button>
          )}
          {row.hub && chatAgentId && <ProjectChatButton agentId={chatAgentId} projectId={row.multica_project ?? null} />}
        </div>
      )}

      {!row.hub && !row.dia_spec && row.multica_project && <CreateDiamond row={row} people={people} rows={rows} />}
      {!row.hub && row.dia_spec && <DiamondSyncState row={row} />}
      {(row.hub || row.dia_spec) && !row.dia_archived && row.intake_issue && <KnowledgeShare row={row} me={me} agents={agents} />}

      <section className="flex flex-col gap-2" aria-labelledby="hist">
        <h3 id="hist" className="text-sm font-medium">Opgaver og historik</h3>
        {row.multica_project ? (
          <>
            <div className="flex flex-col gap-3">
              <NewTask projectId={row.multica_project} projectName={row.name} agents={agents} />
              {row.hub && !row.dia_archived && <AddUpdate row={row} agents={agents} />}
            </div>
            <History projectId={row.multica_project} agentName={agentName} />
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
              Projektet findes kun i ClickUp, så der er ingen Multica-historik endnu. Flyt det til Multica for at redigere felterne,
              oprette opgaver til agenter og samle historikken her.
            </p>
            <MoveToMultica row={row} onMoved={onMoved} />
          </div>
        )}
      </section>

      <section aria-labelledby="flds">
        <h3 id="flds" className="mb-2 text-sm font-medium">Felter</h3>
        {row.source === "clickup" && (
          <p className="mb-2 text-xs text-muted-foreground">Felterne kommer fra ClickUp og redigeres der, indtil projektet flyttes til Multica.</p>
        )}
        <dl className="divide-y rounded-lg border text-sm">
          {FIELD_ROWS.map(([k, label]) => (
            <div key={k} className="grid grid-cols-[minmax(0,16rem)_1fr] gap-4 px-3 py-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="tabular-nums">{show(row.fields[k])}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

/** Diamant-fanen: de fire roller, hvornår hver sidst har opdateret, projektlederen og diagrammet. */
export function DiamondTab({ row, chatAgentId, people, rows, viewsKey, me }: { row: Row; chatAgentId: string | null; people: string[]; rows: Row[]; viewsKey: string; me?: string | null }) {
  const admin = useIsAdmin();
  const email = useAuthStore((s) => s.user?.email ?? null);
  const access = diamondAccess(row, { me: me ?? null, email, admin });
  if (!row.hub && !row.dia_spec) {
    return (
      <p className="rounded-md border border-dashed px-4 py-3 text-sm text-muted-foreground">
        Projektet har ingen diamant endnu. Opret den fra Oversigt.
      </p>
    );
  }
  const slug = row.hub ?? row.dia_spec?.slug;
  return (
    <section className="flex flex-col gap-3" aria-label="Diamanten">
      <DiamondSyncState row={row} />
      <ul className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {ROLE_CODES.map((c) => {
          const r = row.diamond?.[c];
          return (
            <li key={c} className="rounded-md border px-3 py-2">
              <div className="text-xs text-muted-foreground">{ROLE_NAME[c]}</div>
              <div className="font-medium">{r?.person || "ikke besat"}{r?.confirmed === false && <span className="font-normal text-muted-foreground"> (skal bekræftes)</span>}</div>
              <div className={`text-xs ${r?.state === "overdue" ? "text-[#CF022D] font-medium" : "text-muted-foreground"}`}>
                {STATE_TEXT[r?.state || "waiting"]} · {r?.text}
              </div>
            </li>
          );
        })}
      </ul>
      {!!row.dia_spec?.stakeholders?.length && (
        <div className="flex flex-col gap-1">
          <div className="text-xs text-muted-foreground">Stakeholders uden for diamanten</div>
          <ul className="flex flex-wrap gap-2 text-sm">
            {row.dia_spec.stakeholders.map((x) => (
              <li key={x.name} className="rounded-md border border-dashed px-3 py-1.5">
                <span className="font-medium">{x.name}</span>{x.title && <span className="text-muted-foreground"> · {x.title}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {row.dia_spec?.project_lead?.person && (
        <div className="flex flex-col gap-1">
          <div className="text-xs text-muted-foreground">Projektleder, uden for diamanten</div>
          <div className="self-start rounded-md border px-3 py-1.5 text-sm">
            <span className="font-medium">{row.dia_spec.project_lead.person}</span>
            <span className="text-muted-foreground"> · har ansvaret for, at projektet og diamanten er opdateret</span>
          </div>
        </div>
      )}
      {row.multica_project && access && (
        <div className="flex flex-wrap items-start gap-2">
          <CreateDiamond key={row.dia_spec ? JSON.stringify([row.dia_spec.roles, row.dia_spec.project_lead]) : "none"} row={row} people={people} rows={rows}
            mode="roles" access={access} />
          {row.dia_spec && access !== "po" && <ArchiveDiamond row={row} />}
        </div>
      )}
      {row.multica_project && !access && (
        <p className="text-xs text-muted-foreground">Kun workspace-admins og projektlederen kan rette roller og arkivere diamanten; Product Owner kan rette stakeholders.</p>
      )}
      {row.hub ? <Diagram url={`/diamond-views/${slug}.svg?v=${viewsKey}`} label="diamant" />
        : <p className="text-sm text-muted-foreground">Diagrammet tegnes, når diamanten er synkroniseret.</p>}
      {chatAgentId && row.hub && (
        <div className="flex flex-wrap items-center gap-3">
          <ProjectChatButton agentId={chatAgentId} projectId={row.multica_project ?? null} />
          <span className="text-xs text-muted-foreground">Skriv fx «Hvad er status på {row.name.split(" (")[0]}?». Svaret kommer i din rolles sprog, med kilder.</span>
        </div>
      )}
    </section>
  );
}

/** Alle projekter som rækker: Multica-projekter (med felter fra intake-issue og diamant fra hubben)
 *  og ClickUp-intake, der endnu ikke er flyttet. Genererede data er basis; Multica er live. */
export function usePortfolio() {
  const email = useAuthStore((s) => s.user?.email ?? null);
  const myId = useAuthStore((s) => s.user?.id ?? null);
  const workspace = useCurrentWorkspace();
  const p = useWorkspacePaths();
  const { data: agents } = useQuery({ ...agentListOptions(workspace?.id ?? ""), enabled: !!workspace?.id });
  const { data: members } = useQuery({ ...memberListOptions(workspace?.id ?? ""), enabled: !!workspace?.id });
  const chatAgent = agents?.find((a) => !a.archived_at && a.name === PROJECT_CHAT_AGENT_NAME);
  const agentName = (id: string | null) => agents?.find((a) => a.id === id)?.name ?? "agent";

  const { data: live, isLoading: liveLoading } = useQuery({
    queryKey: ["portfolio", "live", workspace?.id],
    enabled: !!workspace?.id,
    queryFn: async () => {
      const [projects, intakes] = await Promise.all([
        api.listProjects(),
        api.listIssues({ metadata: { pf_intake: true }, limit: 200 }),
      ]);
      return { projects: projects.projects, intakes: intakes.issues };
    },
    // While a saved diamond waits for the Mac's sync, check every few seconds.
    refetchInterval: (q) => (q.state.data?.intakes.some((i) => {
      const m = i.metadata;
      const dia = typeof m.dia_spec === "string" && m.dia_spec !== m.dia_synced_spec && !m.dia_sync_error;
      const kh = typeof m.kh_share === "string" && m.kh_share !== m.kh_synced && !m.kh_sync_error;
      const drafting = typeof m.kh_draft_requested === "string" && m.kh_draft_requested !== m.kh_draft_for;
      const ctx = !m.ctx_sync_error && (parseContext(m.ctx_spec)?.updated_at ?? null) !== (m.ctx_synced ?? null);
      return dia || kh || drafting || ctx;
    }) ? 5000 : false),
  });
  // Newest activity first, so a few pages cover every project that has been worked on lately.
  // Projects outside them fall back to their own updated_at. No realtime event invalidates this
  // key and the app default is staleTime: Infinity, so refetch on every visit and focus.
  const { data: activity } = useQuery({
    queryKey: ["portfolio", "activity", workspace?.id],
    enabled: !!workspace?.id,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const all: Issue[] = [];
      for (let offset = 0; offset < 300; offset += 100) {
        const res = await api.listIssues({ sort_by: "last_activity", sort_direction: "desc", limit: 100, offset });
        all.push(...res.issues);
        if (res.issues.length < 100) break;
      }
      return projectActivity(all);
    },
  });
  // The generated views change when a sync lands; this key makes the page fetch them again.
  const viewsKey = String((live?.intakes ?? []).map((i) => String(i.metadata.dia_synced_spec ?? "")).join("|")
    .split("").reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7) >>> 0);
  const { text: pfText, error } = useText(`/diamond-views/portfolio.json?v=${viewsKey}`);
  const { text: idxText } = useText(`/diamond-views/index.json?v=${viewsKey}`);
  const pf = useMemo<Portfolio | null>(() => (pfText ? JSON.parse(pfText) : null), [pfText]);
  const index = useMemo<Index | null>(() => (idxText ? JSON.parse(idxText) : null), [idxText]);

  const capex = useCapex();
  const rows = useMemo<Row[]>(() => {
    const capexLabel = (id: string | null) => {
      const c = id ? capex.data?.items.find((x) => x.id === id) : undefined;
      return c ? `${c.number} · ${c.description}` : null;
    };
    const generated = pf?.rows ?? [];
    const intakeBy = new Map((live?.intakes ?? []).filter((i) => i.project_id).map((i) => [i.project_id as string, i]));
    const hubBy = new Map(generated.filter((r) => r.multica_project).map((r) => [r.multica_project as string, r]));
    const moved = new Set((live?.intakes ?? []).map((i) => i.metadata.pf_clickup_id).filter(Boolean) as string[]);
    const person = (id: string | null | undefined) => {
      const m = members?.find((x) => x.user_id === id);
      return m ? [{ name: m.name, initials: m.name.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase(), color: "#002643" }] : [];
    };
    const out: Row[] = [];
    for (const pr of live?.projects ?? []) {
      const intake = intakeBy.get(pr.id);
      const hub = hubBy.get(pr.id);
      const extra = fieldsFromMeta(intake?.metadata);
      const spec = parseSpec(intake?.metadata.dia_spec);
      // Saved roles show at once; the activity state per person comes from the last sync.
      const archived = !!spec?.archived;
      const diamond = archived ? undefined : spec ? Object.fromEntries(ROLE_CODES.map((c) => {
        const v = hub?.diamond?.[c];
        const person = spec.roles[c]?.person ?? null;
        const same = v && v.person === person;
        return [c, { person, confirmed: spec.roles[c]?.confirmed !== false,
          state: same ? v.state : person ? "waiting" : "vacant", text: same ? v.text : person ? "afventer første note" : "ikke besat" }];
      })) as Row["diamond"] : hub?.diamond;
      out.push({
        ...(hub ?? {}),
        source: "multica", id: pr.id, name: pr.title,
        number: typeof intake?.metadata.pf_number === "string" ? intake.metadata.pf_number : null,
        url: (intake?.metadata.pf_clickup_url as string) || hub?.url || null,
        status: (intake?.metadata.pf_status as string) || PROJECT_TO_PF[pr.status] || "open",
        assignees: hub?.assignees?.length ? hub.assignees : person(pr.lead_type === "member" ? pr.lead_id : null),
        priority: pr.priority === "none" ? null : pr.priority,
        start_date: pr.start_date?.slice(0, 10) ?? null, due_date: pr.due_date?.slice(0, 10) ?? null,
        updated: pr.updated_at, activity: [activity?.get(pr.id), pr.updated_at].filter(Boolean).sort().at(-1) ?? null, description: pr.description || hub?.description || "", subtasks: 0,
        fields: { ...(hub?.fields ?? {}), ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== null)),
          ...(capexLabel(extra.capex_id as string | null) ? { capex: capexLabel(extra.capex_id as string | null) } : {}) },
        multica_project: pr.id, intake_issue: intake?.id ?? null, intake_meta: intake?.metadata,
        lead_id: pr.lead_type === "member" ? pr.lead_id : null,
        diamond, dia_spec: spec, dia_archived: archived, ...(archived ? { hub: null } : {}),
        dia_pending: !!spec && intake?.metadata.dia_spec !== intake?.metadata.dia_synced_spec,
        dia_error: typeof intake?.metadata.dia_sync_error === "string" ? intake.metadata.dia_sync_error : null,
      });
    }
    const clickup = generated.filter((r) => r.source === "clickup" && !moved.has(r.id) && r.status !== "closed");
    return [...out, ...clickup.map((r) => ({ ...r, activity: r.updated }))];
  }, [pf, live, members, capex.data, activity]);

  const me = index && email ? index.accounts[email.toLowerCase()] ?? null : null;
  const myHubs = new Set(index?.people.find((x) => x.name === me)?.roles.map((r) => r.project) ?? []);
  const isMine = (r: Row) => (!!r.hub && myHubs.has(r.hub)) || (!!myId && r.lead_id === myId);
  const find = (id: string | null) => (id ? rows.find((r) => r.id === id) ?? rows.find((r) => r.multica_project === id) ?? null : null);
  const project = (r: Row | null) => live?.projects.find((x) => x.id === r?.multica_project) ?? null;

  return { pf, index, rows, me, isMine, find, project, error, loading: !live && liveLoading, agents: agents ?? [], agentName, chatAgentId: chatAgent?.id ?? null, viewsKey };
}
