# Opgradering af forken til upstream Multica v0.14.0 (MATA-419)

Plan, ikke kode. Tallene er målt 2026-12-04 med en prøve-merge af `v0.14.0` ind i
`fork/matas/diamonds` (`5b6b094f2`), som er smidt væk igen.

## Udgangspunkt

| | |
|---|---|
| Forkens base | upstream `v0.4.42`, merge-base `5fde73278` (2026-09-09) |
| Mål | tagget `v0.14.0` (2026-12-02). `origin/main` er 37 commits længere (migrationer til 769). |
| Afstand | 1.800 upstream-commits til `v0.14.0`, 1.837 til `origin/main` |
| Vores ændringer | 89 commits (118 med merges) i 134 filer: 65 nye, 69 ændrede |
| Overlap | 66 filer er ændret begge steder. 35 giver tekstkonflikt, 31 merger rent. |
| Migrationer | vi har to (`457_matas_viewer_role`, `458_mcp_trail_log`). Upstream har 301 nye (457–762), og nr. 457 og 458 er også brugt upstream. |

**Anbefaling:** merge `v0.14.0` (ikke `main`) ind på en ny gren `matas/upgrade-v0.14`, løs
konflikterne i én merge-commit, og lav resten som separate commits pr. område. Skøn: **9–11
arbejdsdage** fordelt på 9 delopgaver (afsnit 7).

---

## 1. Opgørelse af vores ændringer

Næsten al vores kode ligger i **nye filer** (`matas_*.go`, `incoming_mcp*.go`, `_portfolio/`,
`capex/`, `team/`, `agent-overview/`), og vores data ligger i issue- og projekt-metadata
(`dia_spec`, `pf_*`, kontekst, beslutninger). Det er derfor overgangsstederne — router,
navigation, metadata-handleren, rollerne — der koster, ikke selve funktionerne.

### 1.1 Diamanter, portefølje og projekter

Commits: `e434a2110` (Intake i sidebar), `5d2538c82`, `b817df675`, `99e39d39b` (Diamonds-side),
`76af7dfcd`–`fe3a51728` (portefølje, opret/ret projekter, flyt fra ClickUp), `9ac75b878`–`a40b05dbf`
(projektliste med Oversigt/Kanban/Diamant, Opret/Ret/Arkivér diamant, deling med Knowledge
Hub, `dia_spec`), `646c51b3c`, `f9da9452a`, `ec76d688e`, `b64037002` (Tilføj opdatering,
diasshow), `796c1834b`, `ac5c6a9bd` (billeder gennem GDPR-gaten), `d49376636`–`08e5ae7fc`,
`06bc0e1f2`, `eeb18b49c` (sortering efter aktivitet, spøgelsesvisning af lukkede),
`dabe14ba9` (Projektnummer), `2cdaccfed`, `c1935f45c` (interessenter), `2610fbf2a` (navnetjek),
`77e8a5052` (kun admins ændrer en diamant), `69eae2e17`–`1b5190cc1` (diamond-views og auth).

Filer:
- Nye: `apps/web/app/[workspaceSlug]/(dashboard)/projects/_portfolio/*` (portfolio.tsx alene er
  1.804 linjer), `diamonds/page.tsx`, `projects/team/page.tsx`, `apps/web/app/diamond-views/*`,
  `server/internal/handler/matas_project_number.go`, `docker-compose.diamonds.yml`.
- Ændrede: `projects/page.tsx` (vores liste, upstreams side bag `?view=classic`),
  `projects/[id]/page.tsx` (fanerne Oversigt, Diamant, Kontekst, Beslutninger),
  `server/internal/handler/issue_metadata.go` (vagter for `dia_spec`, `pf_capex`, kontekst,
  reserverede nøgler), `server/internal/handler/file.go` (`.pptx`), `apps/web/next.config.ts`
  (upload på 100 MB).

### 1.2 Capex

Commits: `434cc43fc`, `a8c01cbf3`, `6d8135ca6`, `f88fd29de`, `a69073a5e`, `4f37123ca`,
`ff8ebf28d`, `9d7099728`, `fc417fdb5`, `963900cdb`, `70be54a84`.
Filer: `capex/page.tsx`, `_portfolio/capex-usage*.ts`, `incoming_mcp_matas_usage.go`,
`packages/core/issues/ws-updaters.ts` (invaliderer Capex-cachen), `packages/views/runtimes/index.ts`
(eksporterer `estimateCost`).

### 1.3 Roller (MATA-286, MATA-282, MATA-263)

Commits: `fd6f16e88` (projektleder og læser/`viewer`), `160dd7bf0` (beslutninger bekræftes af
rettighedshaverens egen konto), `77e8a5052`, `bc93bc4ea`–`744181a28` (Team-side for admins).
Filer: `server/internal/middleware/viewer.go` (allowlist), `server/cmd/server/viewer_gate_test.go`,
`server/cmd/server/router.go` (gate på alle autentificerede grupper, `/membership`, realtime
lukket for viewer), `server/internal/handler/workspace.go` (`GetMyMembership`,
`normalizeMemberRole`), `migrations/457_matas_viewer_role.*`, `apps/web/app/[workspaceSlug]/layout.tsx`
+ `viewer-page.tsx`, `packages/core/types/workspace.ts`, `packages/core/workspace/queries.ts`,
`packages/views/settings/components/members-tab.tsx`, locales `settings.json`, `team/page.tsx`.

### 1.4 GDPR-gate

Ingen egen server-kode: gaten er agenten «GDPR Compliance Gate». Forken sætter metadata
(`gdpr_review_only`, `gdpr_check`, `intake_source`) i `incoming_mcp.go` og
`incoming_mcp_matas.go`, og portefølje-siden sender opdateringer og billeder gennem den. Påvirkes
af upstreams ændringer i issue-oprettelse og task-tokens (afsnit 3).

### 1.5 Indgående MCP, hukommelse og trail-log

Commits: `e7e357248`, `45e70b14c`, `b714eddfb`, `fb306edae`, `3541ee2c2`, `e88f761e2`,
`05be4658e`, `3facfe107`, `572b96481`, `160073977`, `f471cc90d`, `4b21dd30f`, `e54306471`,
`8cb780e6f`.
Filer (alle nye undtagen router og manifest): `incoming_mcp.go`, `incoming_mcp_matas*.go`,
`matas_apps/view.html`, `matas_memory*.go`, `matas_synergy*.go`, `matas_context_*.go`,
`matas_interview.go`, `matas_project_context.go`, `matas_trail_log.go`,
`migrations/458_mcp_trail_log.*`, `workspace_delete_manifest_test.go`,
`server/internal/service/issue.go` (`IssueSubmission`: idempotent oprettelse med `request_id`).

### 1.6 Agentoverblik (MATA-371)

Commits: `c678a6a62`, `77bbd2bcc`, `9097e3750`, `90c4b66d7`, `c5fea6bd2`.
Filer: `agent-overview/*`, `apps/web/app/agent-views/*`, `packages/core/paths/*`,
`packages/views/layout/route-icon-components.tsx`, `app-sidebar.tsx`.

### 1.7 Issues, indbakke og chat

Commits: `09f3bde64` («Last activity»-sortering), `05ff4c7c7` (hurtigfiltre i indbakken),
`dc61a6d50` (projekt-dokumenter som vedhæftninger), `4dfd4890b`, `67df719eb`
(`?agent=&project=` i chat).
Filer: `view-store.ts`, `sort.ts`, `issues-header.tsx`, `issue-detail.tsx` (`AttachmentList`),
`inbox-page.tsx`, `inbox-quick-filters.tsx`, `chat-page.tsx`, `search-command.tsx` (søgeord for
vores sider).

### 1.8 CLI, daemon og scheduler

Commits: `c967f5f91` (MATA-366: `issue get` læser Markdown-vedhæftninger ind i `documents[]`),
`913c7422c` (MATA-287: daemonen giver ikke runtime-brugerens MCP-servere videre til agenter),
`e834b1650` (autopiloter indhenter et slot, Mac'en sov igennem), `cb2038df3`.
Filer: `cmd_issue.go`, `cmd_issue_documents*.go`, `internal/cli/client.go`
(`GetBytesLimited`), `daemon.go`, `runtime_mcp*.go`, `pkg/agent/codebuddy.go`, `claude_test.go`,
`codex_test.go`, `scheduler/jobs_autopilot*.go`, `cmd/server/main.go`
(`AUTOPILOT_SCHEDULE_MAX_LATENESS`), `CLI_AND_DAEMON.md`, `apps/docs/content/docs/cli.mdx`,
`builtin_skills/multica-platform/references/issues.md`.

---

## 2. Konfliktliste: de 66 overlappende filer

Sværhed: **L** = mekanisk, minutter; **M** = kræver at forstå upstreams nye kode, under en time;
**S** = vores ændring skal bygges om på upstreams nye struktur.
«Rent» betyder ingen tekstkonflikt, men filen skal stadig tjekkes: prøve-mergen viste skjulte
konflikter (markeret ⚠).

### 2.1 De 35 med tekstkonflikt

| Fil | Sværhed | Strategi |
|---|---|---|
| `packages/views/layout/app-sidebar.tsx` | **S** | Slettet upstream i «multica 1.0» (`7c186016a`): sidebaren er erstattet af en rail (`app-rail.tsx`, `RAIL_SPACES` i `packages/core/paths/spaces.ts`) og paneler (`layout/panels/work-panel.tsx`, `team-panel.tsx`). Tag upstreams sletning. Genopbyg vores punkter (Intake, Team, Capex, Agenter → Overblik, admin-filter) i Work- og Team-panelerne. Se beslutning 3. |
| `packages/views/layout/app-sidebar.test.tsx` | **S** | Slet med filen; skriv vores tests om mod panelerne. |
| `server/cmd/server/router.go` | **M** | 7 hunks; upstream +912/−186. Tag upstream, sæt vores ruter og `viewerGate` ind igen på de nye grupper. `viewer_gate_test.go` går hele routeren igennem og fanger en glemt rute. |
| `server/internal/service/issue.go` | **M** | 4 hunks. Genindsæt `IssueSubmission` og den idempotente ID-udledning på upstreams nye `Create`. |
| `server/internal/handler/issue_metadata.go` | **M** | Genindsæt vagterne. ⚠ `SetIssueMetadataKey` returnerer nu `db.SetIssueMetadataKeyRow`, ikke `db.Issue`: 5 af vores filer kompilerer ikke (`matas_context_draft.go`, `matas_project_context.go`, `matas_project_number.go`, `matas_synergy_new_project.go`, `incoming_mcp_matas_usage.go`). |
| `server/internal/handler/workspace.go` | L | Genindsæt `GetMyMembership` og `viewer` i `normalizeMemberRole` (som nu også kender `guest`). |
| `server/internal/handler/workspace_delete_manifest_test.go` | L | Én linje: `mcp_trail_log`. |
| `server/cmd/server/main.go` | L | Genindsæt `AUTOPILOT_SCHEDULE_MAX_LATENESS`. |
| `server/internal/cli/client.go` | L | Genindsæt `GetBytesLimited` og `ResponseTooLargeError` (nye funktioner, kun placeringen konflikter). |
| `server/internal/daemon/daemon.go` | **M** | Upstream +2545/−713 og har ændret MCP-sammenfletningen (Cursor-login, OpenCode JSONC). Genindfør `resolveTaskMcpConfig` og «sæt altid mcpConfig» på upstreams kode, ellers får agenter igen brugerens egne MCP-servere (MATA-287). |
| `server/internal/daemon/runtime_mcp.go` | **M** | Som ovenfor; vores allowlist (`runtimeMcpAllowEnv`) skal lægges oven på upstreams nye discovery. |
| `server/internal/daemon/runtime_mcp_test.go`, `runtime_mcp_workspace_test.go` | M | Følger koden ovenfor. `runtime_mcp_allow_test.go` (ny) skal stadig bestå. |
| `server/pkg/agent/codex_test.go` | L | Vores tests tilføjet nær upstreams; behold begge. |
| `apps/web/app/[workspaceSlug]/layout.tsx` | M | Genindsæt viewer-tjekket (`myMembershipOptions` → `ViewerPage`) i upstreams nye layout. Skal ske før upstreams guest-redirect, så en viewer aldrig ser shell'en. |
| `apps/web/app/[workspaceSlug]/(dashboard)/projects/[id]/page.tsx` | **S** | Upstream har gjort projektsiden til et dokument med insights-sidebar og Activity-fane (`6c23dac8b`). Vores faner (Oversigt, Diamant, Kontekst, Beslutninger) skal sættes ind i den nye side i stedet for at erstatte den. |
| `packages/core/paths/paths.ts`, `route-icons.ts` | L | Genindsæt vores ruter; tilføj dem også i `spaces.ts` (`SPACE_BY_SEGMENT`), så rail'en ved, hvilket rum de hører til. |
| `packages/core/types/api.ts` | L | `allow_duplicate`; upstream sender det nu selv fra CLI'en. Behold én definition. |
| `packages/core/types/workspace.ts` | L | `MemberRole` = upstreams (inkl. `guest`) + `viewer`. |
| `packages/core/issues/ws-updaters.ts`, `ws-updaters.test.ts` | L | Genindsæt Capex-invalideringen i upstreams nye updater. |
| `packages/views/inbox/components/inbox-page.tsx` | M | Indbakken er skrevet om (+1003/−449). Placer `InboxQuickFilters` i den nye side; tjek om upstreams nye filtre gør vores overflødige (beslutning 9). |
| `packages/views/issues/components/issue-detail.tsx`, `issue-detail.test.tsx` | M | Issue-siden er skrevet om (+2325/−1044, ny sidebar i kort). Genindsæt `AttachmentList`. |
| `packages/views/issues/components/issues-header.tsx` | M | 2 hunks; genindsæt `last_activity` i sorteringsmenuen. |
| `packages/views/issues/utils/sort.ts` | L | Genindsæt `last_activity`-case. |
| `packages/views/search/search-command.tsx`, `search-command.test.tsx` | M | Kommandopaletten er skrevet om (+355/−903). Vores søgeord skal ind i den nye struktur. |
| `packages/views/settings/components/members-tab.tsx` | **M** | 4 hunks. Upstream har faner (All/Members/Guests) og en flad rollemenu. `viewer` skal ind som rolle, også i invitationsdialogen. |
| `packages/views/locales/{en,ja,ko,zh-Hans}/settings.json` | L | Viewer-tekster; genindsæt i alle fire. |
| `packages/views/locales/en/layout.json` | L | Navigationsetiketter; flyttes med navigationen. |

### 2.2 De 31, der merger rent

| Fil | Sværhed | Strategi |
|---|---|---|
| `apps/web/next.config.ts` | ⚠ L | Mergen giver to `experimental`-nøgler i samme objekt; den sidste vinder og upstreams indstillinger forsvinder. Flyt `proxyClientMaxBodySize` ind i upstreams blok. |
| `server/internal/scheduler/jobs_autopilot.go` | ⚠ M | Kompilerer ikke: upstream bruger stadig `maxAutopilotScheduleLateness`, som vi har omdøbt. Tilpas, og kør `jobs_autopilot_test.go`. |
| `server/cmd/multica/cmd_issue.go` | ⚠ L | Kalder `hydrateIssueMarkdownDocuments`, som kræver `cli.GetBytesLimited` (se ovenfor). |
| `packages/core/api/client.ts` | L | Tjek at vores metoder ikke dublerer upstreams nye. |
| `packages/core/paths/reserved-slugs.ts`, `tab-subject.ts`, `diagnostics/diagnostic-context.ts` | L | Tjek mod upstreams nye ruter (`docs`, `apps`, `members`). |
| `packages/core/workspace/queries.ts` | L | `myMembershipOptions`; tjek nøglen mod upstreams member-queries. |
| `packages/core/issues/stores/view-store.ts` | L | `last_activity`. |
| `packages/views/chat/chat-page.tsx` | L | `?project=`; tjek mod upstreams chat-ændringer. |
| `packages/views/layout/route-icon-components.tsx` | L | Ikoner til vores ruter. |
| `packages/views/inbox/components/inbox-page.test.tsx`, `packages/views/issues/utils/sort.test.ts` | L | Kør. |
| `apps/web/app/[workspaceSlug]/layout.test.tsx` | L | Kør; tilpas til den nye shell. |
| `packages/views/locales/*/{inbox,issues}.json`, `locales/{ja,ko,zh-Hans}/layout.json` (11 filer) | L | JSON-gyldighed og dubletnøgler tjekkes af i18n-testene. |
| `server/internal/handler/file.go` | L | `.pptx`. Tjek at upstreams upload-grænse stadig matcher 100 MB i `next.config.ts`. |
| `server/pkg/agent/codebuddy.go`, `claude_test.go` | L | Kommentarer og tests til MATA-287. |
| `builtin_skills/multica-platform/references/issues.md` | L | Tjek at vores tilføjelse stadig passer til upstreams omskrevne tekst. |
| `CLI_AND_DAEMON.md`, `apps/docs/content/docs/cli.mdx` | L | Dokumentation. |

### 2.3 Skjulte brud i vores nye filer

Prøve-mergen kompileret med upstreams side i konfliktfilerne viste, ud over ovenstående:
- `truncateRunes` er nu også defineret upstream (`issue_environment_control.go`): omdøb vores i
  `incoming_mcp_matas.go`.
- `h.fillStatusCategory` tager nu `projectaccess.Hidden`: upstream har **private projekter**.
  Vores MCP-kald (`incoming_mcp.go`, `incoming_mcp_matas_usage.go`) skal sende den rigtige
  værdi, så et privat projekt ikke slipper ud gennem MCP eller porteføljen.
- Frontend: alle `@multica/*`-imports fra vores nye filer findes stadig i v0.14.0. `tsc` er ikke
  kørt på prøve-mergen.

---

## 3. Funktioner, upstream nu dækker

| Upstream | Hvad det er | Vores kode | Anbefaling |
|---|---|---|---|
| **Gæster** (`guest`, MUL-9420, `ec943222e`, `0a6fcb2bb`) | Medlem, der kun ser de projekter, rækken er `project_member` af, med læseadgang til issues, ingen agenter, ingen realtime. Bruger Multicas UI. | `viewer` (MATA-286): ingen UI overhovedet, kun portal og MCP-læseværktøjer. | **Behold `viewer`, byg ovenpå.** Det er en anden rolle: en gæst ser issue-indhold i Multica, en læser må ikke. Men lån upstreams maskineri: constraint med begge roller, `roleRank`, members-faner. Se 3.1. |
| **Adgang kun for godkendte konti** (`ACCESS_ALLOWED_EMAILS`, `ad746a6aa`) | Én liste over konti, der må logge ind og kalde API'et (også PAT, task-tokens, daemon). | Intet. | **Tag i brug** (beslutning 5). Læsere logger ind med PAT fra MCP-klienter og er dermed også omfattet; deres domæne skal stå på listen. |
| **Hærdet login** (#11790) | Verifikationskoder som HMAC, rate limits, dev-kode kun ved `APP_ENV=development`. | Intet. | **Tag upstreams.** Tjek før udrulning, at login ikke hviler på en fast dev-kode (beslutning 6). |
| **Krypterede agent-hemmeligheder** (#11790) | Agent-env, launch-args og MCP-config krypteret med datanøgler pakket af **AWS KMS**. | Intet. | **Lad være slået fra** (`MULTICA_DATA_KEY_KMS_KEY_ID` usat; giver en advarsel i loggen). Kræver AWS KMS, som vi ikke har lokalt. |
| **Task-run-rollecap** (#11790, `middleware/task_run.go`) | En agentkørsel handler med den laveste rolle blandt runtime-ejer, agent-ejer, den der startede og den ansvarlige; kørsler uden menneske er capped på `member`. | `matasDiamondGuard` (kun admins ændrer en diamant), vagter i `issue_metadata.go`. | **Byg ovenpå, risiko for MATA-286.** Se 3.1. |
| **Rettigheder i run-logs** (`105434734`, `0c5ee1f07`) | Agent-ejer kan skjule værktøjs-input/-output for andre end sig selv og admins; admins kan rydde en logs indhold; base64-hemmeligheder redigeres. | Intet. | **Tag i brug** for «GDPR Compliance Gate» og agenter, der læser persondata (beslutning 7). |
| **Workspace Docs** (`d24fa0daa`, altid slået til) | Dokumenter med mapper, live-redigering (kræver `collab`-servicen), kommentarer, historik, `multica doc` i CLI. | Projekt-dokumenter som vedhæftninger (`dc61a6d50`), `documents[]` i `issue get` (MATA-366), hubs i hermes. | **Behold vores nu**, sammenlign bagefter. Docs kan senere erstatte projekt-dokumenterne, men hub-indholdet ejes af `sync_diamonds.py` og skal ikke flyttes i samme hug (beslutning 10). |
| **Private projekter / `project_member`** | Projekter, kun medlemmer ser. | Porteføljen og MCP læser alle projekter. | **Byg ovenpå:** vores læsninger skal respektere `projectaccess` (afsnit 2.3). |
| **Ny projektside** (`6c23dac8b`) | Projektet som dokument med insights og Activity-fane. | Vores faner på projektsiden. | **Byg ovenpå:** vores faner ind i den nye side. |
| **Connected Apps / remote MCP** (`/api/apps/mcp`) | Agenter kalder eksterne MCP-apps (Mobbin) over OAuth. | `/api/mcp` er et **indgående** MCP-endpoint for Claude/Opus. | **Behold vores.** Ingen overlap ud over navnet. |
| **Indbakke, sortering, aktivitet** | Ny indbakke og visninger. Ingen «Last activity»-sortering i v0.14.0. | `last_activity`, hurtigfiltre. | Behold; tjek om upstreams nye filtre dækker vores hurtigfiltre. |

### 3.1 Hvad påvirker MATA-286 (læserrollen)

1. **Constraint.** Upstreams `699_member_guest_role` erstatter `member_role_check` og
   `workspace_invitation_role_check` med `('owner','admin','member','guest')` `NOT VALID`.
   Eksisterende viewer-rækker overlever (ingen scan), men bagefter kan en viewer hverken
   inviteres eller få sin række opdateret. Vores migration skal køre efter 699 og sætte
   foreningen af rollerne (afsnit 4).
2. **Task-run-cap.** `roleRank` i `middleware/task_run.go` giver en ukendt rolle −1 («fail
   closed»). Når en læser via `multica_ask_project` opretter et issue, som en agent besvarer,
   er læseren «den der startede», og agentkørslen får rollen `viewer`. Så rammer agentens egne
   kald vores `viewerGate` og kan ikke engang poste svaret. Løsning: `viewer` i `roleRank`
   (under `guest`), og afgør, om læserens spørgsmål skal oprettes med en servicekonto eller
   agenten som ansvarlig, så kørslen ikke arver læserens rettigheder (beslutning 4).
3. **Maskin-credentials capped på member.** Kørsler uden menneske (autopiloter) er capped på
   `member`. Agenter, der skriver admin-beskyttede nøgler (`dia_spec` via
   `matasDiamondGuard`), vil få 403, hvis de bruger task-token. diamond-sync bruger Daniels PAT
   og er ikke ramt, men det skal bekræftes i generalprøven for hver agent, der skriver metadata.
4. **Guest-logik i UI.** Upstream redirecter gæster, skjuler agenter og bruger polling. Vores
   `ViewerPage` skal stå før al guest-logik i layoutet, og `members-tab` skal kunne vise og
   tildele `viewer` ved siden af `guest`.
5. **Realtime.** Upstream lukker realtime for gæster; vores `membershipChecker` lukker for
   viewers. Saml de to tjek i én funktion, så en fremtidig upstream-ændring ikke åbner for den
   ene.
6. **`ACCESS_ALLOWED_EMAILS`** gælder også læsere; deres domæne skal på listen.

---

## 4. Migrationsstrategi

### 4.1 Hvordan migreringen virker

- `server/internal/migrations.ExtractVersion` bruger **hele filnavnet uden suffix** som version
  (`457_matas_viewer_role`), og `schema_migrations(version TEXT PRIMARY KEY)` gemmer det. Vores
  457/458 og upstreams 457/458 er altså forskellige versioner for løberen.
- Filerne sorteres **leksikalsk** (`sort.Strings`), og hver fil, der ikke står i
  `schema_migrations`, køres. Backend-containeren kører `migrate up` ved opstart
  (`docker/entrypoint.sh`).
- Readiness-tjekket (`AllVersions`) kræver, at **alle** filer på disken er registreret.
- Men `TestMigrationNumericPrefixesAreUnique` (`server/internal/migrations/migrations_lint_test.go`)
  og `scripts/check-migration-numbers.mjs` kræver unikke numre fra 129. Vores 457/458 får
  testen til at fejle. **Omnummerering er nødvendig.**

### 4.2 Ny nummerering

Vores migrationer får en blok, der ligger efter alt upstream, både numerisk og leksikalsk:
**`90001_`, `90002_`, …** (upstream er ved 769; en `9xxxx`-blok sorterer efter `1000_`–`8999_`
og er unik). Navnet bevarer «matas»:

| Nu | Bliver |
|---|---|
| `457_matas_viewer_role` | `90001_matas_viewer_role` |
| `458_mcp_trail_log` | `90002_matas_mcp_trail_log` |

### 4.3 Indhold, idempotent

`90001_matas_viewer_role.up.sql`:
```sql
-- Matas (MATA-286): viewer next to upstream's roles. Runs after 699_member_guest_role,
-- which replaced these constraints without viewer. NOT VALID like 699: widening a
-- whitelist cannot fail on existing rows.
ALTER TABLE member
    DROP CONSTRAINT IF EXISTS member_role_check,
    ADD CONSTRAINT member_role_check
    CHECK (role IN ('owner', 'admin', 'member', 'guest', 'viewer')) NOT VALID;
ALTER TABLE workspace_invitation
    DROP CONSTRAINT IF EXISTS workspace_invitation_role_check,
    ADD CONSTRAINT workspace_invitation_role_check
    CHECK (role IN ('admin', 'member', 'guest', 'viewer')) NOT VALID;
-- The rows of the old numbering; this file replaces them.
DELETE FROM schema_migrations WHERE version = '457_matas_viewer_role';
```
Down: som nu, men gendan upstreams constraint (med `guest`), og slet ikke gæster.

`90002_matas_mcp_trail_log.up.sql`: samme indhold som 458 med `CREATE TABLE IF NOT EXISTS` og
`CREATE INDEX IF NOT EXISTS`, plus `DELETE FROM schema_migrations WHERE version = '458_mcp_trail_log'`.

### 4.4 Hvad der sker på hver database

- **Live-databasen** (har `457_matas_viewer_role` og `458_mcp_trail_log`): upstreams 301 nye
  køres i rækkefølge (inkl. `457_task_message_output_truncated`, `458_agent_task_cancellation_actor`
  og `699_member_guest_role`), derefter 90001 (genåbner for viewer, sletter den gamle række)
  og 90002 (tabellen findes; intet sker ud over at slette den gamle række).
- **Ny/test-database:** alt kører fra 001; 90001/90002 opretter rollerne og tabellen.
- **Kørt to gange / genstart midt i:** begge filer er idempotente, og løberen springer
  registrerede versioner over.

Prøvet i MATA-423 på en midlertidig database migreret med `5b6b094f2` og med et viewer-medlem
og en `mcp_trail_log`-række: 303 migrationer kørte (301 upstream og vores 2), begge rækker er
der bagefter, `schema_migrations` har præcis de 788 versioner, der ligger på disken, readiness
svarer 200, og et nyt `migrate up` kører intet.

### 4.5 Fremover

- Matas-migrationer får altid næste nummer i 9xxxx-blokken, aldrig upstreams næste nummer.
- Ved hver upstream-merge: `git diff <forrige>..<ny> -- server/migrations server/internal |
  grep -E 'member_role_check|workspace_invitation_role_check|mcp_trail_log'`. Rører upstream en
  af dem igen i en migration, skal vi have en ny 9xxxx-migration, der genindsætter `viewer`.
  Tests tæller med: upstreams `TestUnknownMemberRoleGrantsNothing` (`guest_access_test.go`)
  gendannede constraint'en med en fast liste uden `viewer`, så alle senere tests og
  testdatabasen mistede rollen. MATA-423 lod den gendanne den definition, den fandt.
- `TestMatasViewerSurvivesAllMigrations` (`matas_roles_test.go`) indsætter efter alle
  migrationer en viewer-invitation og et viewer-medlem og fejler, hvis en af constraint'erne
  er lukket igen.

---

## 5. Generalprøve

Formål: den opgraderede backend migrerer en kopi af live-data, og vores funktioner virker
bagefter. Live-databasen og live-containerne røres ikke; backups bliver på Mac'en.

1. **Kopi (kun læsning af live).** `docker exec multica-postgres-1 pg_dump -U multica -Fc multica >
   ~/multica-backups/rehearsal-$(date +%F).dump`. `pg_dump` læser kun; Daniel kører det eller
   godkender det.
2. **Midlertidig database.** `docker run --rm -d --name mata-419-rehearsal-db -e POSTGRES_USER=multica
   -e POSTGRES_PASSWORD=rehearsal -e POSTGRES_DB=multica -p 127.0.0.1:55440:5432
   pgvector/pgvector:pg17`, derefter `pg_restore --no-owner -d …` af kopien.
3. **Migrer.** Fra `server/` på `matas/upgrade-v0.14`: `DATABASE_URL=… go run ./cmd/migrate up`.
   Gem loggen. Forventet: 301 + 2 kørte, resten «skip». Mål tiden.
4. **Tjek skemaet.**
   - `SELECT count(*) FROM schema_migrations` = antal filer; ingen `457_matas_*`/`458_mcp_*`.
   - `pg_get_constraintdef` på `member_role_check` indeholder `viewer` og `guest`.
   - Eksisterende viewer-medlemmer er der stadig; en ny viewer-invitation kan indsættes.
   - `mcp_trail_log` har samme antal rækker som før.
5. **Start backend mod kopien** på en anden port (`PORT=18080`, samme `MATAS_*`-miljø og
   read-only mounts fra `docker-compose.diamonds.yml`, **uden** SMTP/Resend og uden
   integrationsnøgler, så intet sendes ud). Ingen daemon peger på den, så autopiloter, der
   fyrer, lægger kun opgaver i kø.
6. **Frontend** fra grenen med `pnpm dev` mod port 18080.
7. **Tjekliste** (hvert punkt med resultat i generalprøvens rapport):
   - Diamanter: Diamonds-siden, projektlisten, en projektside med fanerne Oversigt, Diamant,
     Kontekst, Beslutninger; Opret/Ret/Arkivér diamant som admin og som ikke-admin (403).
   - Portefølje og Capex: tal på Capex-siden svarer til før; Projektnummer uændret.
   - MCP: `tools/list` og `multica_list_projects`, `multica_search_memory`,
     `multica_decision_log`, `multica_synergy_check` med en PAT; trail-log skriver en række.
   - Læser: log ind som viewer → portal-siden; `POST /api/mcp` virker, alt andet 403;
     `multica_ask_project` giver et svar fra agenten (punkt 3.1.2).
   - Agenter: listen, en agents MCP-config og env vises korrekt (ukrypteret).
   - Autopiloter: listen; scheduleren registrerer jobbet med `AUTOPILOT_SCHEDULE_MAX_LATENESS`.
   - Login: verifikationskode med det miljø, live kører med.
   - `go test ./internal/...` og handler-testene mod en tom testdatabase (CLAUDE.md-opskriften).
8. **Ryd op:** `docker stop mata-419-rehearsal-db`; dumpen bliver i `~/multica-backups`.

---

## 6. Udrulning og rollback

### 6.1 Før

- Generalprøven er bestået, og grenen er reviewet.
- Vælg et tidspunkt uden kørende agenter. Stop daemonen (`launchctl bootout …`) og vent, til
  ingen opgaver er `running`.
- **Backups:**
  - Logisk: `pg_dump -Fc` som i 5.1, navngivet `pre-v0.14-<dato>.dump`.
  - Kold kopi af volumerne `multica_pgdata` og `multica_backend_uploads`: stop postgres og
    backend, `docker run --rm -v multica_pgdata:/v -v ~/multica-backups:/b alpine tar czf
    /b/pgdata-pre-v0.14.tgz -C /v .` (tilsvarende uploads), start postgres igen.
  - Images: `docker tag multica-backend:dev multica-backend:pre-v0.14` og
    `docker tag multica-web:dev multica-web:pre-v0.14`.
  - Binær: `cp ~/.local/bin/multica-fork ~/.local/bin/multica-fork.pre-v0.14`.

### 6.2 Rækkefølge

1. **Backend.** Byg (`… build backend`), `up -d --no-deps backend`. Entrypointet migrerer.
   Følg loggen til «Done.» og readiness på `/healthz`. Upstream tåler ældre daemons og
   frontends, så backend går først.
2. **Frontend.** Byg (`… build frontend`, ca. 10 min; kan bygges mens backend migrerer),
   `up -d --no-deps frontend`. Hård genindlæsning i browseren.
3. **`collab`** kun hvis beslutning 10 siger live-redigering af Docs; ellers udelades profilen.
4. **CLI og daemon.** Byg `server/cmd/multica` fra grenen til `~/.local/bin/multica-fork`, og
   Daniel kører `launchctl bootstrap`. Tjek `multica daemon status` og at en agentopgave
   kører.
5. **Desktop-appen** sidst, bygget fra samme gren (den bruger `packages/views` og skal have
   vores sider). Den gamle app virker imod den nye server i mellemtiden.
6. **Røgtest:** punkt 7 fra generalprøven i kort form mod live.

### 6.3 Rollback

Upstreams 301 migrationer kan ikke rulles tilbage med `migrate down` i praksis (flere
dataretter og fjernede kolonner). Rollback er derfor **gendannelse**, ikke down-migrering.

| Hvornår det fejler | Gør |
|---|---|
| Byg fejler | Intet er ændret. Ret og byg igen. |
| Migrering fejler midtvejs | Migrationerne kører ikke i én transaktion, så databasen er halvt migreret. Stop backend og postgres, gendan den kolde volumenkopi (`tar xzf` i en tom `multica_pgdata`), `docker tag multica-backend:pre-v0.14 multica-backend:dev`, `up -d`. |
| Fejl opdaget efter start, samme dag | Som ovenfor, plus `multica-web:pre-v0.14` og den gamle binær. Data skrevet efter opgraderingen går tabt; derfor stoppes daemonen og autopiloter, til røgtesten er bestået. |
| Fejl opdaget senere | Ret fremad på grenen. Gendannelse koster for meget data. |

Daemon og CLI rulles tilbage ved at kopiere `multica-fork.pre-v0.14` tilbage og køre
`launchctl bootout/bootstrap`.

---

## 7. Fremgangsmåde

### 7.1 Merge, ikke rebase

- **Rebase** ville genspille 89 commits oven på 1.800, og de samme filer (router, sidebar,
  metadata-handler) ville give konflikt igen og igen i mange commits. Historikken med 29
  merge-commits for MATA-issues ville gå tabt, og alt, der peger på vores SHA'er (issues,
  kommentarer), ville pege forkert.
- **Merge** løser hver konflikt én gang, bevarer historikken og er den samme operation, vi skal
  bruge hver anden uge fremover.
- Review af selve merge-commiten: `git show --remerge-diff <merge>` viser kun, hvordan
  konflikterne blev løst.

### 7.2 Grene

```
fork/matas/diamonds ──┐
                      ├─ matas/upgrade-v0.14   (merge v0.14.0 + delopgaver)
v0.14.0 ──────────────┘
```
Hver delopgave er en gren fra `matas/upgrade-v0.14` med eget review og merges ind i den.
`matas/diamonds` røres ikke, før hele opgraderingen er godkendt; så merges
`matas/upgrade-v0.14` ind (fast-forward eller én merge).

Mens opgraderingen står på, kan der komme nye commits på `matas/diamonds`. Merge dem ind i
`matas/upgrade-v0.14` løbende, ikke omvendt.

### 7.3 Delopgaver og skøn

| # | Delopgave | Dage |
|---|---|---|
| 1 | **Merge-commit.** Merge `v0.14.0`, løs alle 35 konflikter minimalt, så Go og TypeScript kompilerer. Sidebaren slettes (punkterne kommer i 5). Viewer-gaten på plads i routeren. | 1,5 |
| 2 | **Backend-tilpasning.** `SetIssueMetadataKeyRow`, `fillStatusCategory`/private projekter, `truncateRunes`, `IssueSubmission`, scheduleren, `next.config.ts`. `go test ./internal/...` og handler-tests mod testdatabase grønne. | 1 |
| 3 | **Migrationer.** 90001/90002 som i afsnit 4, test for viewer-constraint efter alle migrationer, lint-testen grøn. | 0,5 |
| 4 | **Læserrollen oven på guest og task-run-cap** (3.1): `roleRank`, fælles realtime-tjek, `multica_ask_project`-kørsler, MCP respekterer private projekter. | 1,5 |
| 5 | **Navigation.** Først en skitse til Daniel (beslutning 3); derefter Intake, Team, Capex, Diamonds, Agents → Overview ind i rail/paneler; `spaces.ts`, søgning, ikoner, tests. | 1,5 |
| 6 | **Øvrig frontend.** Projektsiden med vores faner, indbakkens filtre, issue-siden, sortering, members-fanen med viewer, locales. `tsc` og pakketests grønne. | 1,5 |
| 7 | **Daemon og CLI.** MATA-287 oven på upstreams runtime-MCP, `issue get` med `documents[]`, dokumentation. | 0,5 |
| 8 | **Generalprøve** (afsnit 5) med rapport. | 1 |
| 9 | **Udrulning** (afsnit 6) og opfølgning. | 0,5 |
| | **I alt** | **9,5** (regn med 9–11) |

1–3 er serielle. 4–7 kan laves parallelt bagefter. 8 kræver 1–7. Juniorerne kan tage dele af 6
og 7; 1, 3 og 4 bør ligge hos Multica-udvikler.

---

## 8. Fremover: tæt på upstream

- **Fast merge hver anden uge** af seneste upstream-release (ikke `main`) ind i en gren
  `matas/upstream-<version>`, samme fremgangsmåde: prøve-merge, konfliktliste, review,
  generalprøve på en databasekopi, udrulning. Med 1.800 commits på tre måneder er det cirka
  300 commits pr. merge, og typisk en dags arbejde. Kan laves som en autopilot, der opretter
  issuet med konfliktlisten.
- **Hold vores kode i egne filer.** Det, der merger rent i dag, er det, der ligger i
  `matas_*.go`, `_portfolio/`, `capex/` osv. Nye funktioner bør følge samme mønster: hooks på
  én linje i upstreams filer, logikken i vores egne.
- **Én liste over berøringspunkter** i upstreams filer (router, metadata-handler, layout,
  members-tab, navigation, daemonens MCP), vedligeholdt i dette dokument eller i
  `docs/matas/touchpoints.md`, så hver merge ved, hvor den skal kigge.
- **Migrationer** i 9xxxx-blokken og tjek af constraint-ændringer upstream (4.5).
- **Kør `scripts/check-migration-numbers.mjs`** og lint-testen før hver merge til
  `matas/diamonds`.
- **Overvej at bidrage tilbage** det, der ikke er Matas-specifikt (`last_activity`-sortering,
  autopilot-indhentning efter søvn, idempotent issue-oprettelse). Det kræver Daniels
  godkendelse, fordi det er synligt uden for Daniels repositories.

---

## Beslutninger (Daniel, 2026-12-04)

1. **Mål:** `v0.14.0`, release-tagget, ikke `origin/main`.
2. **Metode:** merge ind i en ny gren `matas/upgrade-v0.14`. `matas/diamonds` røres ikke, før
   hele opgraderingen er godkendt. Hver delopgave afleveres på sin egen gren til review.
3. **Navigation:** Daniel vil se en **skitse først**. Delopgave 5 starter med en skitse af railen
   og panelerne med vores sider (Intake, Team, Capex, Diamonds, Agents → Overview), med
   forslaget herunder som udgangspunkt, fx et screenshot af grenen med pladsholdere. Ingen
   navigationskode, før Daniel har valgt.
   Forslaget: Diamonds, Capex og Team i Work-panelet (kun admins ser Capex og Team), Agents →
   Overview i Team-panelet, Intake som genvej i Work. Upstream har et rum, der hedder «Team»
   (agenter, squads, medlemmer), så vores Team-side bør omdøbes, fx «Personer».
4. **Læserrollen:** `viewer` beholdes ved siden af `guest`. Når en læser spørger via
   `multica_ask_project`, står agenten eller en servicekonto som ansvarlig for kørslen; læseren
   står kun som afsender i metadata, så kørslen ikke arver læserens rettigheder (3.1, punkt 2).
5. **`ACCESS_ALLOWED_EMAILS`:** slås til med Matas' domæner. Generalprøvens rapport foreslår den
   endelige liste, og Daniel bekræfter den før udrulning. Listen må ikke lukke daemonens eller
   diamond-syncens adgang ude.
6. **Login:** live bruger ingen fast dev-kode (`MULTICA_DEV_VERIFICATION_CODE` er tom,
   `APP_ENV=production`; tjekket af Claude Code). Intet at gøre.
7. **Run-logs:** værktøjsdetaljer begrænses (`tool_details_visibility = restricted`) for de
   agenter, der læser persondata: GDPR Compliance Gate, Indbakke-radar, Svarskriver, Project
   Knowledge Assistant og andre, der læser mails, mødenoter eller rå opdateringer. Listen
   bekræftes i generalprøven.
8. **Nedetid:** cirka en time uden for arbejdstid, efter en bestået generalprøve. Rollback samme
   dag er gendannelse af backup og er accepteret.
9. **Indbakke:** vores hurtigfiltre beholdes.
10. **Docs:** projekt-dokumenterne beholdes som vedhæftninger. Workspace Docs og `collab` slås ikke
    til nu; vi sammenligner efter opgraderingen.
11. **Kadence:** fast merge af seneste upstream-release hver anden uge via en autopilot, der
    opretter opgaven med konfliktlisten til Multica-udvikler. Claude Code reviewer, Daniel
    godkender udrulningen. Autopiloten oprettes efter opgraderingen; delopgave 9 foreslår dens
    opsætning.
