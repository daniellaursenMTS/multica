# Runbook: udrulning af v0.14, rollback og kadencen (MATA-429)

Daniel udruller. Agenter udruller ikke, rører ikke live-containerne, den live database eller
`~/.local/bin`. Planen og beslutningerne står i `docs/matas/upgrade-v0.14.md` på grenen
`agent/mata-419-upgrade-plan` (afsnit 6 er grundlaget for denne runbook). Generalprøven er
MATA-428.

Hvert skridt har en kommando, et **tjek** og et **hvis det fejler**. Kommandoerne er skrevet til
zsh i Terminal på Mac'en og køres i rækkefølge i samme vindue, fordi skridt 1 definerer
hjælpefunktioner, som de andre bruger.

## Overblik

| | Hvad | Tid |
|---|---|---|
| F1–F4 | Forudsætninger, dagen før eller samme dag: godkendelse, merges, `pre-v0.14`-tag | – |
| 1–3 | Hjælpere, stop daemonen, backups | 15 min |
| 4–6 | Miljø, byg og start backend, migrering til readiness, omdøb agenten | 10 min |
| 7 | Byg og start frontend | 10–15 min |
| 8–9 | CLI og daemon, desktop-appen | 5 min |
| 10 | Røgtest | 15 min |
| 11 | Run-logs `restricted` | 5 min |

**Vindue:** cirka en time uden for arbejdstid (beslutning 8), mandag–torsdag efter kl. 18:

- Fredag eftermiddag kører Ugebrev og Ugeopdatering.
- Hverdage 06.30 og 07.30 kører Godmorgen og Frigiv junioropgaver.
- Den natlige backup (`dk.matas.multica-backup`) kører kl. 03.15.
- Indbakke-radar kommer som webhook fra n8n gennem `multica-radar-tunnel`. Mens backenden er
  nede, fejler den. Vælg et tidspunkt, hvor n8n ikke sender.

Multica er nede fra skridt 3d (kold kopi) til skridt 7, og daemonen er nede fra skridt 2 til
skridt 8.

---

## F. Forudsætninger

### F1. Godkendt

- Alle ni delopgaver er godkendt. Generalprøven (MATA-428) er bestået.
- MATA-473 (Docs i railen, Docs-popuppen og spørgeskemaet skjult) og MATA-477 (Matas
  Intelligence) er merget ind i `matas/upgrade-v0.14`.
- Grenen fra MATA-429 (denne runbook og `ANALYTICS_DISABLED` i `docker-compose.diamonds.yml`)
  er merget ind i `matas/upgrade-v0.14`.

**Tjek:**
```sh
cd ~/dev/multica && git fetch fork
git log --oneline --first-parent fork/matas/upgrade-v0.14 | grep -E 'MATA-(473|477|429)'
git show fork/matas/upgrade-v0.14:docker-compose.diamonds.yml | grep ANALYTICS_DISABLED
```

### F2. `matas/diamonds` ind i `matas/upgrade-v0.14` først

Planens 7.2: nye commits på `matas/diamonds` merges ind i upgrade-grenen, ikke omvendt.

```sh
git log --oneline fork/matas/upgrade-v0.14..fork/matas/diamonds
```

**Tjek:** listen er tom.

**Hvis den ikke er tom:** merge `fork/matas/diamonds` ind i upgrade-grenen på en gren
`agent/<issue-key>-…`, med review som de andre delopgaver. Kør derefter handler-testene.

> **Status 10.12.2026:** listen har tre commits: MATA-481 på `matas/diamonds` (`510a597fc`,
> `8792b73ec`, `7a5d6b563`). MATA-481 blev lavet to gange, én gang pr. gren. Upgrade-grenen
> har sin egen udgave (`067aca2c4`). En prøve-merge giver konflikter i 9 filer, fordi de to
> udgaver har forskellige hjælpefunktioner: `setIssueMetadataScalar` og
> `matasSetIssueMetadataKey`. Tager man upgrade-grenens side i de 9 filer, bringer mergen kun
> `setIssueMetadataScalar` ind i `issue_metadata.go`, og den bliver ubrugt. Det betyder
> sandsynligvis `git merge -s ours fork/matas/diamonds`, men det skal bekræftes i et review.
> Upgrade-grenens udgave skal dække alt, hvad `matas/diamonds`-udgaven gør.

### F3. Merge `matas/upgrade-v0.14` ind i `matas/diamonds` (Daniel, efter godkendelse)

Udrulningen bygger fra `~/dev/multica` på `matas/diamonds`, ligesom i dag
(`~/dev/docker-local-ca/README.md`). Andre sessioner arbejder i den mappe. Skift ikke gren
over deres uncommittede ændringer.

```sh
cd ~/dev/multica
git status --short                                  # skal være tom
git switch matas/diamonds && git pull --ff-only fork matas/diamonds
git tag -f pre-v0.14 HEAD                            # den commit, live bygges fra i dag
git merge --ff-only fork/matas/upgrade-v0.14         # F2 gør det til en fast-forward
git push fork matas/diamonds
```

**Tjek:**
- `git log --oneline -1` viser upgrade-grenens spids.
- `git describe --tags --match 'v0.14*'` viser `v0.14.0-…`.
- `git rev-parse pre-v0.14` er den commit, live kørte før.

**Hvis det fejler:**
- `git status` er ikke tom: find ud af, hvis ændringerne er, før du går videre.
- `--ff-only` afvises: F2 er ikke gjort færdig. Lav F2 først.

`pre-v0.14` er et lokalt tag og skubbes ikke. Rollback (R2, R3) tjekker det ud for at få de
gamle compose-filer.

### F4. Agenter siden 9.12

Run-log-listen i skridt 11 er bekræftet af Daniel 10.12.2026. Nye agenter skal nævnes til
bekræftelse:

```sh
docker exec multica-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -c "SELECT name, created_at::date FROM agent WHERE created_at >= '\''2026-12-09'\'' AND archived_at IS NULL ORDER BY created_at"'
```

**Tjek:** tom (10.12.2026: ingen; den nyeste er Stack-vagt fra 7.12). Står der en agent, så
afgør, om den skal være `restricted`, før du går i gang.

---

## Udrulning

### 1. Hjælpere

```sh
cd ~/dev/multica
B=$HOME/multica-backups; D=$(date +%Y%m%d); mkdir -p "$B" && chmod 700 "$B"
dc() {
  docker compose \
    -f "$HOME/dev/multica/docker-compose.selfhost.yml" \
    -f "$HOME/dev/multica/docker-compose.selfhost.build.yml" \
    -f "$HOME/dev/Opal-transcriper/chrome-extension/native/multica.compose.yml" \
    -f "$HOME/dev/multica/docker-compose.diamonds.yml" \
    -f "$HOME/dev/docker-local-ca/docker-compose.local-ca.yml" \
    --project-directory "$HOME/dev/multica" "$@"
}
q() { docker exec multica-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tA -v ON_ERROR_STOP=1 -c "$1"' sh "$1"; }
COUNTS="SELECT (SELECT count(*) FROM schema_migrations) || ' migr, ' || (SELECT count(*) FROM agent WHERE archived_at IS NULL) || ' agenter, ' || (SELECT count(*) FROM autopilot) || ' autopiloter, ' || (SELECT count(*) FROM project) || ' projekter, ' || (SELECT count(*) FROM issue) || ' issues, ' || (SELECT count(*) FROM mcp_trail_log) || ' trail'"
q "$COUNTS" | tee "$B/counts-pre-v0.14-$D.txt"
```

- `dc` er de samme compose-filer, som live kører med (`docker inspect multica-backend-1`
  viser dem), plus `docker-local-ca`, som skal med for at kunne bygge bag Trend Micro.
- `q` kører en SQL-forespørgsel i postgres-containeren, så adgangskoden bliver i containeren.

**Tjek:** tællingen vises, med `487 migr`. Gem tallene: røgtesten sammenligner med dem.

### 2. Stop daemonen

```sh
q "SELECT count(*) FROM agent_task_queue WHERE status IN ('dispatched', 'running')"
launchctl bootout gui/$(id -u)/dk.matas.multica-selfhost-daemon
```

**Tjek:**
- Forespørgslen giver `0`, før du stopper daemonen. Kører der noget, så vent, eller annullér
  opgaven i Multica.
- `launchctl print gui/$(id -u)/dk.matas.multica-selfhost-daemon` siger «Could not find
  service».
- `pgrep -fl 'multica-fork daemon'` er tom.

**Hvis det fejler:** står processen der stadig, så find dens PID med `pgrep -fl 'multica-fork
daemon'` og stop præcis den med `kill <pid>`. Stop aldrig processer efter navn.

### 3. Backups

Live kører stadig. Først den logiske dump, så de kolde kopier, med stack'en stoppet.

```sh
# 3a. Logisk dump, som den natlige backup (pg_backup.sh), læst tilbage med pg_restore --list
(umask 077; docker exec multica-postgres-1 sh -c 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$B/pre-v0.14-$D.dump")
docker exec -i multica-postgres-1 pg_restore --list < "$B/pre-v0.14-$D.dump" | grep -c ' TABLE DATA '

# 3b. Images: præcis dem, containerne kører med nu
docker tag "$(docker inspect -f '{{.Image}}' multica-backend-1)" multica-backend:pre-v0.14
docker tag "$(docker inspect -f '{{.Image}}' multica-frontend-1)" multica-web:pre-v0.14

# 3c. Binæren til daemon og CLI
cp -p ~/.local/bin/multica-fork ~/.local/bin/multica-fork.pre-v0.14

# 3d. Kold kopi af volumerne: stop frontend, backend og postgres, tar, start postgres igen
docker stop multica-frontend-1 multica-backend-1 multica-postgres-1
docker run --rm -v multica_pgdata:/v:ro -v "$B":/b pgvector/pgvector:pg17 tar czf "/b/pgdata-pre-v0.14-$D.tgz" -C /v .
docker run --rm -v multica_backend_uploads:/v:ro -v "$B":/b pgvector/pgvector:pg17 tar czf "/b/uploads-pre-v0.14-$D.tgz" -C /v .
chmod 600 "$B"/*pre-v0.14-$D*
docker start multica-postgres-1
```

`pgvector/pgvector:pg17` bruges til tar, fordi image'et allerede ligger lokalt. Så skal der
ikke hentes et nyt image gennem Trend Micro.

**Tjek:**
- 3a: tallet er over 100 (generalprøvens kopi havde 113 tabeller med data). Dumpen er cirka
  25 MB eller mere.
- 3b: `docker images | grep pre-v0.14` viser to images.
- 3c: `~/.local/bin/multica-fork.pre-v0.14 version` viser `0.4.42-matas`.
- 3d: `ls -lh "$B"/*pre-v0.14-$D*` viser fire filer, ingen af dem tomme.
  `docker run --rm -v "$B":/b:ro pgvector/pgvector:pg17 tar tzf "/b/pgdata-pre-v0.14-$D.tgz" | grep -c PG_VERSION`
  er mindst 1.
- `docker inspect -f '{{.State.Health.Status}}' multica-postgres-1` er `healthy` efter få sekunder.

**Hvis det fejler:**
- 3a fejler: stop. Live er urørt. Start daemonen igen (skridt 8, kun `launchctl bootstrap`
  med den gamle binær).
- 3d fejler: start de tre containere igen
  (`docker start multica-postgres-1 multica-backend-1 multica-frontend-1`). Live kører som før.
  Find fejlen, før du prøver igen.

### 4. Miljø

Ændringerne kommer fra Daniels beslutninger 9.12.2026 efter generalprøven (MATA-428).
Værdierne er ikke hemmelige. Kommandoerne viser dem, men ingen andre værdier fra `.env`.

```sh
cd ~/dev/multica
for kv in 'ACCESS_ALLOWED_EMAILS=*@matasgroup.com,*@matas.dk' 'ANALYTICS_DISABLED=1'; do
  k=${kv%%=*}; sed -i '' "/^$k=/d" .env; printf '\n%s\n' "$kv" >> .env
done
grep -E '^(ACCESS_ALLOWED_EMAILS|ANALYTICS_DISABLED)=' .env
grep -cE '^(MULTICA_DATA_KEY_KMS_KEY_ID|COLLAB_SECRET|GOOGLE_ANALYTICS_ID|POSTHOG_API_KEY)=.' .env
grep -cE '^COMPOSE_PROFILES=.*collab' .env
```

- `ACCESS_ALLOWED_EMAILS`: generalprøven viste, at `*@matasgroup.com` lukker daemonen,
  diamond-syncen, CLI'en, MCP-PAT'erne og agentkørslernes task-tokens ind. De hører alle til en
  `matasgroup.com`-konto. Andre domæner får 403 `access_not_allowed`. Eksterne læsere skal
  tilføjes med fuld adresse, fx `,navn@firma.dk`.
- `ANALYTICS_DISABLED=1`: `docker-compose.selfhost.yml` sender ikke variablen videre, så
  `docker-compose.diamonds.yml` gør det (MATA-429). Frontendens PostHog-nøgle kommer fra
  serverens `/api/config`, som respekterer samme variabel. `GOOGLE_ANALYTICS_ID` forbliver tom.
- Ingen `MULTICA_DATA_KEY_KMS_KEY_ID` og ingen `collab`-profil (beslutning 10). Docs-popuppen,
  «Docs» i railen og spørgeskemaet er skjult i koden (MATA-473).

**Tjek:**
- Første `grep` viser præcis de to linjer.
- De to tællinger giver `0` og `0`.

**Hvis det fejler:** står en af de fire nøgler med en værdi, så tøm den (`KEY=`). Står
`collab` i `COMPOSE_PROFILES`, så fjern den.

### 5. Byg og start backend

```sh
~/dev/docker-local-ca/make-dockerfiles.sh
dc build backend
T0=$(date -u +%Y-%m-%dT%H:%M:%SZ); echo "$T0" > "$B/started-v0.14-$D.txt"
dc up -d --no-deps backend
```

`T0` er tidspunktet, fra hvilket data går tabt ved en rollback (R3).

**Tjek:** `dc build` slutter uden fejl, og `docker inspect -f '{{.Config.Image}}
{{.Image}}' multica-backend-1` viser `multica-backend:dev` med et nyt image-ID, ikke `pre-v0.14`'s.

**Hvis det fejler:**
- Bygget fejler: se R1.
- `certificate not trusted` i bygget: `make-dockerfiles.sh` er ikke kørt, eller `-f …local-ca.yml`
  mangler.

### 6. Følg migreringen til readiness, og omdøb agenten

```sh
docker logs -f multica-backend-1      # Ctrl-C, når «Starting server...» er kommet
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8080/readyz
q "SELECT count(*), count(*) FILTER (WHERE version IN ('457_matas_viewer_role', '458_mcp_trail_log')) FROM schema_migrations"
q "SELECT conname || ': ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conname IN ('member_role_check', 'workspace_invitation_role_check')"
docker exec multica-backend-1 printenv ACCESS_ALLOWED_EMAILS ANALYTICS_DISABLED
docker logs multica-backend-1 2>&1 | grep -m1 'analytics disabled'

# Knowledge Hub hedder Matas Intelligence fra v0.14 (MATA-477): multica_ask_project slår agenten op på navn.
multica-fork --profile selfhost agent update e809fb27-b7f0-4be2-9694-7f3f7831e3ac --name "Matas Intelligence"
multica-fork --profile selfhost agent get e809fb27-b7f0-4be2-9694-7f3f7831e3ac --output json | grep -ciE 'knowledge hub'
```

Den gamle `multica-fork` bruges her. Den nye bygges først i skridt 8.

**Tjek:**
- Loggen viser `Running database migrations...`, cirka 303 linjer `up` (301 fra upstream,
  `90001_matas_viewer_role` og `90002_matas_mcp_trail_log`), `Done.` og `Starting server...`.
  I generalprøven tog det 1,6 s.
- `/readyz` giver `200`.
- `schema_migrations` er `788|0`.
- Begge constraints indeholder `guest` og `viewer`.
- `printenv` viser de to værdier fra skridt 4, og loggen har `analytics disabled via
  ANALYTICS_DISABLED`.
- Agenten hedder «Matas Intelligence». Den sidste `grep` giver `0` eller viser, hvor
  beskrivelsen eller instruktionen stadig nævner «Knowledge Hub». Ret beskrivelsen i samme
  omgang. Instruktionen ejes af `matas-ai-automation` (se «Efter udrulningen»).

**Hvis det fejler:**
- Loggen viser en fejl i en migration, og containeren genstarter i ring: `docker stop
  multica-backend-1`, gem loggen (`docker logs multica-backend-1 > "$B/migrate-fail-$D.log"
  2>&1`) og gå til R2.
- `/readyz` giver 503, efter at serveren er startet: loggen og svaret (`curl -sS
  http://127.0.0.1:8080/readyz`) siger, hvad der mangler. Hvis det ikke kan rettes på 15 min,
  så gå til R2.
- Backenden stopper med en fejl om `ACCESS_ALLOWED_EMAILS`: en ugyldig post stopper opstarten.
  Ret linjen i `.env` og kør `dc up -d --no-deps backend` igen.
- `agent update` giver 403 `access_not_allowed`: CLI'ens konto er ikke på listen. Ret listen i
  `.env`, og kør `dc up -d --no-deps backend` igen.

### 7. Byg og start frontend

Bygget tager cirka 10 minutter. Det kan startes i et andet vindue, så snart skridt 5 er i gang.
Kør `cd ~/dev/multica` og definér `dc` fra skridt 1 i det nye vindue.

```sh
dc build frontend
dc up -d --no-deps frontend
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/
```

Porten er `FRONTEND_PORT` fra `.env` (3001 i dag). `docker port multica-frontend-1 3000` viser
den.

**Tjek:** svaret er `200` eller en `3xx` til login. Lav en hård genindlæsning i browseren
(Cmd-Shift-R). Railen har ikke «Docs», og der kommer ingen Docs-popup.

**Hvis det fejler:**
- Bygget fejler: frontenden er allerede stoppet (skridt 3d). Start den gamle med `docker tag
  multica-web:pre-v0.14 multica-web:dev && dc up -d --no-deps --no-build --force-recreate
  frontend`, så siden virker. Ret derefter, og byg igen. Den gamle frontend mod den nye backend
  er ikke prøvet. Gå til R3, hvis den ikke virker.
- Siden er hvid, eller API-kald fejler: tjek `docker logs multica-frontend-1`. Fejler det
  stadig, så gå til R3.

### 8. CLI og daemon (Daniel)

```sh
cd ~/dev/multica/server
go build -ldflags "-X main.version=v0.14.0-matas -X main.commit=$(git rev-parse --short HEAD) -X main.date=$(date -u +%Y-%m-%dT%H:%M:%SZ)" -o ~/.local/bin/multica-fork.new ./cmd/multica
mv ~/.local/bin/multica-fork.new ~/.local/bin/multica-fork
multica-fork version
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dk.matas.multica-selfhost-daemon.plist
cd ~/dev/multica
```

**Tjek:**
- `multica-fork version` viser `multica v0.14.0-matas (commit: …)`.
- `launchctl print gui/$(id -u)/dk.matas.multica-selfhost-daemon | grep -E 'state|pid'` viser
  `state = running` og en PID.
- `multica-fork --profile selfhost daemon status` viser daemonen som online.
- `tail -20 ~/.multica/profiles/selfhost/launchd.log` har ingen fejl.
- En agentopgave kører: prøven sker i røgtesten (punkt 5).

**Hvis det fejler:**
- `go build` fejler: den gamle binær ligger uændret. Start daemonen med den
  (`launchctl bootstrap …`). Upstream tåler ældre daemons (planens 6.2). Ret senere.
- Daemonen starter ikke eller får 401/403: se loggen. Lyder fejlen `access_not_allowed`, så
  ret `ACCESS_ALLOWED_EMAILS` (skridt 4) og genstart backenden. Ellers kan du rulle daemonen
  tilbage med R5.

### 9. Desktop-appen

Den installerede `/Applications/Multica.app` (0.9.0) er **upstreams signerede app**. Den
opdaterer sig selv fra `multica-ai/multica` på GitHub og er ikke bygget fra forken. Den har ikke
vores sider i dag og får dem heller ikke med v0.14. Planens 6.2 forudsatte en app bygget fra
grenen.

**Beslutning til Daniel:**
- **(a) Anbefalet:** behold upstreams app, og brug web-appen til vores sider.
  - Tjek efter udrulningen, at appen logger ind og viser issues mod den nye server.
  - Opdaterer appen sig selv til en release, der er nyere end serveren, kan den kræve noget,
    serveren ikke har. Så må du bruge web-appen, til næste merge er ude.
- **(b)** Byg vores egen usignerede app fra `matas/diamonds`:
  ```sh
  cd ~/dev/multica && pnpm install --frozen-lockfile
  CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @multica/desktop package -- --mac --arm64
  ```
  Kopiér derefter appen fra `apps/desktop/dist/` til `/Applications`. Det er ikke prøvet
  (MATA-429 «Ikke verificeret»). En ad hoc-signeret app opdaterer sig ikke selv, og den kan
  blive erstattet, hvis upstreams app installeres igen.

**Tjek:** appen åbner, er logget ind og viser indbakken.

**Hvis det fejler:** brug web-appen. Desktop-appen er ikke nødvendig for udrulningen.

### 10. Røgtest

Planens 5.7 i kort form, mod live. Brug en privat browser til login, så din normale session
bliver ved med at virke, hvis mail ikke virker.

| # | Tjek | Forventet |
|---|---|---|
| 1 | `q "$COUNTS"` | `788 migr`. Agenter, autopiloter og projekter som i skridt 1. Issues og trail mindst som før. |
| 2 | Projektlisten, en projektside med fanerne Oversigt, Diamant, Kontekst, Beslutninger | Indlæses uden fejl. |
| 3 | Capex-siden | Viser tal og Capex-numre. |
| 4 | Railen og en ny privat session | Ingen «Docs», ingen Docs-popup, intet «How did you hear about Multica?» (MATA-473). |
| 5 | I Claude med `matas-multica`: `multica_list_projects`, derefter `multica_ask_project` med et testspørgsmål på et delt projekt | Listen kommer. Spørgsmålet bliver til et issue til Matas Intelligence, daemonen tager det, og der kommer et svar. Det tjekker omdøbningen og daemonen på én gang. |
| 6 | `q "SELECT count(*) FROM mcp_trail_log"` efter punkt 5 | Højere end i punkt 1. |
| 7 | `python3 ~/dev/matas-ai-automation/diamond/sync_diamonds.py --dry-run` | Kører uden 403 (`access_not_allowed`). Diamond-syncens PAT er på listen. |
| 8 | Log ind i den private browser med din adresse | Koden kommer med mail. Mail var **ikke** med i generalprøven. |
| 9 | Agentlisten og en autopilot i UI | Som før. Scheduleren starter uden fejl: `docker logs multica-backend-1 2>&1 \| grep -i autopilot \| tail -5`. |
| 10 | Opal-udvidelsen i Chrome, hvis den er i brug | Virker som før (`MCP_ALLOWED_EXTENSION_IDS` er uændret). |

**Hvis det fejler:**
- Fejlen er lille og kan rettes på grenen: notér den på MATA-429 og ret den fremad (R4).
- Diamanter, MCP eller login er brudt, og det kan ikke rettes samme aften: R3.

Næste morgen: tjek, at Godmorgen (06.30) og Frigiv junioropgaver (07.30) har kørt. Tjek også,
at den næste Indbakke-radar-webhook har lavet et issue. Webhooks gennem allowlisten er ikke
prøvet.

### 11. Run-logs (beslutning 7)

`tool_details_visibility = restricted` for de syv, der læser persondata (MATA-432 4.12.2026,
MATA-428 9.12.2026, bekræftet af Daniel 10.12.2026). Alle andre står på `everyone`.

| Agent | ID |
|---|---|
| GDPR Compliance Gate | `3689bcbf-138d-4bfc-84bc-2634620735c6` |
| Indbakke-radar | `4b3ba60d-fdd2-47e8-8786-7b787f4471e3` |
| Svarskriver | `f8ae9096-2982-4324-9a16-9231d89b86d0` |
| Orchestrator | `a997e0bc-4b1d-4690-b2a3-fb499eb8a6cd` |
| Videnstjek (tidligere Project Knowledge Assistant, MATA-479) | `36b65830-b8cb-4f31-a5f2-af763f0d55da` |
| Morgenbrief | `7afe9937-1706-4b05-8e0d-52a891196adb` |
| Stack-vagt | `e5846279-4bf2-408f-a527-545433b903f5` |

Kun en person kan ændre feltet, ikke en agentkørsel. Brug én af to måder:

- **I UI'et:** åbn agenten, gå til indstillingerne og slå «Restrict tool details» til.
- **Med API'et**, som i generalprøven, med et personligt access token fra din egen konto:
  ```sh
  read -rs PAT   # indsæt tokenet; det gemmes ikke
  for id in 3689bcbf-138d-4bfc-84bc-2634620735c6 4b3ba60d-fdd2-47e8-8786-7b787f4471e3 \
            f8ae9096-2982-4324-9a16-9231d89b86d0 a997e0bc-4b1d-4690-b2a3-fb499eb8a6cd \
            36b65830-b8cb-4f31-a5f2-af763f0d55da 7afe9937-1706-4b05-8e0d-52a891196adb \
            e5846279-4bf2-408f-a527-545433b903f5; do
    curl -sS -o /dev/null -w "$id %{http_code}\n" -X PUT "http://127.0.0.1:8080/api/agents/$id/" \
      -H "Authorization: Bearer $PAT" -H 'X-Workspace-ID: ec52e0cf-a53a-4d4c-b6cc-756af7d94c65' \
      -H 'Content-Type: application/json' -d '{"tool_details_visibility":"restricted"}'
  done
  unset PAT
  ```

**Tjek:**
- API'et giver `200` for alle syv.
- `q "SELECT tool_details_visibility, count(*), string_agg(name, ', ' ORDER BY name) FROM agent WHERE archived_at IS NULL GROUP BY 1"`
  viser præcis de syv under `restricted` og resten under `everyone`.
- Åbn en kørsel fra en af de syv som owner. Værktøjslinjen siger «Tool details visible to owner
  and admins only», og input og output vises.
- Visningen som member («Tool details hidden»): live har i dag kun ét medlem, owner. Tjekket
  kan derfor ikke laves på live. Det er prøvet på kopien i generalprøven (MATA-428 punkt 6).
  Når det første member eller admin kommer til, så tjek én kørsel med deres konto.

**Hvis det fejler:**
- `403 only a person can change …`: tokenet er et task-token, ikke dit eget. Brug UI'et.
- `400`: stavefejl i værdien. Den skal være præcis `restricted`.

---

## Efter udrulningen

- **Kommentér på MATA-429:** røgtestens resultat punkt for punkt, tiderne og eventuelle
  rettelser (acceptkriterium 8).
- **Ryd op efter en uge uden problemer:**
  - `docker image rm multica-backend:pre-v0.14 multica-web:pre-v0.14`.
  - `rm ~/.local/bin/multica-fork.pre-v0.14`.
  - Backups i `~/multica-backups` slettes efter Daniels egen regel. Dumpen og tar-filerne
    indeholder persondata.
- **Opfølgning i `matas-ai-automation`** (egne issues, ikke en del af udrulningen):
  - `agents/knowledge-hub-instructions.md` begynder med «You are the Knowledge Hub», og
    `agents/project-summary-instructions.md` beskriver titlen «Knowledge Hub-resumé».
    Resumé-opgaven hedder nu «Matas Intelligence-resumé».
  - `diamond/render_agents.py` finder agenternes instruktion via navnet (`"knowledge-hub":
    ["Knowledge Hub"]`, og gruppen «VIDEN OG HUB»). Efter omdøbningen havner Matas
    Intelligence under «Ingen instruktion», til navnet er rettet dér.
  - `chat-window/server.py` finder agenten via ID og viser kun navnet «Knowledge Hub» som tekst.
- **Kadencen:** opret autopiloten nedenfor.

---

## Rollback

Upstreams 301 migrationer kan ikke rulles tilbage med `migrate down` (dataretter, fjernede
kolonner). Rollback er derfor **gendannelse** af den kolde kopi, ikke down-migrering (planens
6.3).

Når databasen gendannes, kommer agentens navn «Knowledge Hub» og alle run-log-indstillinger
tilbage. Det sker af sig selv, fordi de ligger i databasen.

### R1. Bygget fejler (skridt 5 eller 7)

Et fejlet build ændrer ikke de kørende containere eller databasen.

- **Skridt 5:** backenden er stoppet siden skridt 3d og kører ikke.
  - Vil du prøve igen: ret og byg igen.
  - Vil du opgive aftenen: kør R2 fra punkt 4. Databasen er urørt, så gendannelsen af
    volumenet (punkt 2) kan springes over.
- **Skridt 7:** se skridt 7, «Hvis det fejler».

### R2. Migreringen fejler midtvejs (skridt 6)

Migrationerne kører ikke i én transaktion, så databasen er halvt migreret.

```sh
cd ~/dev/multica
# 1. Stop alt, der bruger databasen
docker stop multica-frontend-1 multica-backend-1 multica-postgres-1
# 2. Gendan den kolde kopi i volumenet (tømmer det først)
docker run --rm -v multica_pgdata:/v -v "$B":/b:ro pgvector/pgvector:pg17 \
  sh -c "find /v -mindepth 1 -delete && tar xzpf /b/pgdata-pre-v0.14-$D.tgz -C /v"
# 3. De gamle compose-filer og images
git switch --detach pre-v0.14
docker tag multica-backend:pre-v0.14 multica-backend:dev
docker tag multica-web:pre-v0.14 multica-web:dev
# 4. Start
docker start multica-postgres-1
dc up -d --no-deps --no-build --force-recreate backend frontend
# 5. Daemonen med den gamle binær (hvis skridt 8 er nået, først R5)
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dk.matas.multica-selfhost-daemon.plist
```

**Tjek:**
- `q "$COUNTS"` er lig med `$B/counts-pre-v0.14-$D.txt`, inklusive `487 migr`.
- `/readyz` giver 200, og siden virker.
- Agenten hedder «Knowledge Hub».
- `git -C ~/dev/multica status -sb` viser `HEAD (no branch)` på `pre-v0.14`.

**Hvis det fejler:**
- Gendan i stedet dumpen i et tomt volumen:
  1. `docker stop multica-backend-1 multica-postgres-1`.
  2. `docker run --rm -v multica_pgdata:/v pgvector/pgvector:pg17 sh -c 'find /v -mindepth 1 -delete'`.
  3. `docker start multica-postgres-1`. Postgres opretter en tom database med `.env`'s bruger.
  4. `docker exec -i multica-postgres-1 sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner' < "$B/pre-v0.14-$D.dump"`.
  5. Fortsæt med punkt 4 ovenfor.
- Uploads-volumenet gendannes kun, hvis det er beskadiget. Migreringen rører det ikke. Kommandoen
  er den samme som punkt 2, med `multica_backend_uploads` og `uploads-pre-v0.14-$D.tgz`.

### R3. Fejl opdaget efter start, samme dag

Som R2, men først R5, hvis den nye daemon er startet. **Data, der er skrevet efter skridt 6, går
tabt:** issues, kommentarer, agentkørsler og MCP-noter. Notér dem, før du gendanner:

```sh
T0=$(cat "$B/started-v0.14-$D.txt")
q "SELECT 'issue ' || number || ': ' || title FROM issue WHERE created_at > '$T0' ORDER BY created_at"
q "SELECT 'kommentar på issue ' || i.number FROM comment c JOIN issue i ON i.id = c.issue_id WHERE c.created_at > '$T0' ORDER BY c.created_at"
```

Derfor starter daemonen først i skridt 8: indtil da kører ingen agent, og der er skrevet mindst
muligt, hvis noget fejler.

### R4. Fejl opdaget senere

Ret fremad. En gendannelse koster for meget data.

1. Lav en gren fra `fork/matas/diamonds`, ret fejlen og få den reviewet.
2. Merge rettelsen ind i `matas/diamonds`.
3. Byg kun den berørte del: `dc build backend && dc up -d --no-deps backend`, eller frontend.

### R5. Kun daemon og CLI

```sh
launchctl bootout gui/$(id -u)/dk.matas.multica-selfhost-daemon
cp -p ~/.local/bin/multica-fork.pre-v0.14 ~/.local/bin/multica-fork
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/dk.matas.multica-selfhost-daemon.plist
```

**Tjek:** `multica-fork version` viser `0.4.42-matas`, og `daemon status` er online.

### Grenen efter en rollback

Efter R2 eller R3 kører live på `pre-v0.14`, men `fork/matas/diamonds` indeholder v0.14. Nye
worktrees, som agenterne laver fra `fork/matas/diamonds`, bygger så oven på kode, der ikke kører.

- **Retter du inden for få dage:** lad grenen stå, og ret fremad.
- **Udskydes opgraderingen:**
  ```sh
  git push --force-with-lease=matas/diamonds:$(git rev-parse fork/matas/diamonds) fork pre-v0.14:matas/diamonds
  ```
  Det sætter grenen tilbage. Mergen ligger stadig på `matas/upgrade-v0.14`. Det er Daniels
  beslutning.

---

## Kadencen: upstream-merge hver anden uge (beslutning 11)

Opret autopiloten **efter** opgraderingen, når runbook'en ligger på `matas/diamonds`.

### Autopiloten

```sh
cd ~/dev/multica
PROMPT=$(awk '/^<!-- autopilot-prompt:start -->$/{f=1;next} /^<!-- autopilot-prompt:end -->$/{f=0} f' \
  docs/matas/upgrade-v0.14-runbook.md)
multica --profile selfhost autopilot create \
  --title "Upstream-merge (den 1. og 15. kl. 07)" \
  --agent "Multica-udvikler" --mode create_issue \
  --project 52b64326-7577-440a-8fd7-8129e5d7f0e7 \
  --issue-title-template "Upstream-merge: prøve-merge af seneste release ({{date}})" \
  --subscriber a4f6b743-4f67-49d3-9ede-a44bbbe20e8b \
  --description "$PROMPT"
multica --profile selfhost autopilot trigger-add <autopilot-id> --kind schedule \
  --cron "0 7 1,15 * *" --timezone Europe/Copenhagen --label "hver anden uge"
```

`<autopilot-id>` er `id` i svaret fra `autopilot create`.

- **Trigger:** cron kan ikke udtrykke «hver anden uge». Den 1. og den 15. i måneden ligger 13–16
  dage fra hinanden og er det nærmeste. Kl. 07 ligger efter Godmorgen (06.30).
- **Opgaven går til Multica-udvikler** i projektet «Multica-opsætning» (`create_issue`).
  Daniel følger issuet.
- **Claude Code reviewer** grenen og rapporten. **Daniel godkender**, om opgraderingen skal
  gennemføres. En gennemførsel får sin egen plan, delopgaver, generalprøve og runbook, som
  v0.14 (MATA-419).

### Prompten

<!-- autopilot-prompt:start -->
Prøve-merge af seneste upstream-release ind i forken (MATA-419, beslutning 11). Fremgangsmåden står i `docs/matas/upgrade-v0.14-runbook.md` på `fork/matas/diamonds`, afsnittet «Kadencen». Planen for v0.14 (`docs/matas/upgrade-v0.14.md` på `fork/agent/mata-419-upgrade-plan`) er forbilledet for rapporten.

1. **Versioner.** `git -C ~/dev/multica fetch origin --tags` og `git -C ~/dev/multica fetch fork`.
   - Forrige: `git -C ~/dev/multica tag --merged fork/matas/diamonds -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1`.
   - Ny: `git -C ~/dev/multica tag -l 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1`.
   - Er de ens, så skriv «Ingen ny upstream-release siden <forrige>» som kommentar, sæt issuet til `in_review` og stop.
2. **Prøve-merge** i din egen worktree: `git -C ~/dev/multica worktree add ~/dev/worktrees/<ISSUE-KEY>-multica -b agent/<issue-key>-upstream-<ny> fork/matas/diamonds`, derefter `git merge --no-ff <ny>`. Løs konflikterne minimalt, så `go build ./...` i `server/` og `pnpm typecheck` er grønne, som i MATA-421. Kompileringsrettelser ligger i separate commits efter merge-commit'en. Kræver en konflikt, at vores kode bygges om på upstreams nye struktur (sværhed S), og kan det ikke gøres i dette issue, så stop efter punkt 3. Foreslå delopgaver i rapporten, og sæt issuet til `blocked`.
3. **Konfliktliste** som planens afsnit 2:
   - Én tabel med tekstkonflikterne: fil, sværhed (L/M/S), strategi.
   - Én tabel med de filer, der er ændret begge steder, men merger rent. Markér med ⚠ dem, der ikke kompilerer eller ændrer adfærd.
   - Filerne ændret begge steder: `comm -12 <(git diff --name-only $(git merge-base fork/matas/diamonds <ny>) fork/matas/diamonds | sort) <(git diff --name-only $(git merge-base fork/matas/diamonds <ny>) <ny> | sort)`.
   - Nævn upstream-funktioner, der overlapper vores (som planens afsnit 3).
4. **Migrationer** (planens 4.5):
   - Antallet af nye upstream-migrationer: `git diff --name-only --diff-filter=A <forrige> <ny> -- server/migrations | grep -c '\.up\.sql$'`.
   - Rører de vores constraints eller tabel? `git diff <forrige> <ny> -- server/migrations server/internal | grep -nE 'member_role_check|workspace_invitation_role_check|mcp_trail_log'`.
   - Ingen upstream-migration må have et nummer i 9xxxx-blokken.
   - `scripts/check-migration-numbers.mjs` og `go test ./internal/migrations/` skal være grønne.
5. **Migrationsprøve fra forrige tilstand.** Kør runbook'ens afsnit af samme navn ordret. `PREV` er en detached worktree på `fork/matas/diamonds` (samme tilstand som live), og `NEW` er prøve-mergen. Brug en midlertidig database med egen port og egen adgangskode, aldrig `localhost:5432` eller Multicas egen database. Fejler prøven, så skriv en ny `9xxxx_matas_…`-migration på grenen, der genindsætter `viewer` i den constraint, upstream har lukket. Kør derefter prøven igen. Mergen må ikke godkendes uden.
6. **Tests:** `go vet ./...` og `MULTICA_REQUIRE_DB=1 go test ./internal/handler/ -count=1` mod databasen fra punkt 5, efter at `TestMatasViewerSurvivesAllMigrations` er kørt med `-v`.
7. **Aflevering:** push `agent/<issue-key>-upstream-<ny>` til `fork` (aldrig `origin`, aldrig `matas/diamonds`). Rapporten skal indeholde:
   - versionerne og antal upstream-commits (`git rev-list --count <forrige>..<ny>`)
   - konfliktlisten
   - migrationsresultatet: antal kørt, constraints, rækkerne bevaret, `--- PASS`
   - testene
   - hvad der ikke er verificeret
   - et skøn i dage for en fuld opgradering

   Sæt issuet til `in_review`. Claude Code reviewer, og Daniel beslutter, om opgraderingen gennemføres. Udrul ikke, og rør ikke live.
<!-- autopilot-prompt:end -->

### Migrationsprøve fra forrige tilstand

`TestMatasViewerSurvivesAllMigrations` kører på en tom database. Dér kører `90001_matas_viewer_role`
altid efter upstreams migrationer. På live er rækkefølgen omvendt: en ny upstream-migration kører
efter 90001. Lukker den `member_role_check` eller `workspace_invitation_role_check` igen, mister
live `viewer`, uden at testen fejler. Denne prøve migrerer derfor først til live-tilstanden og
derefter med prøve-mergen.

```sh
PREV=$HOME/dev/worktrees/<ISSUE-KEY>-prev       # git worktree add --detach … fork/matas/diamonds
NEW=$HOME/dev/worktrees/<ISSUE-KEY>-multica     # prøve-mergen
N=<issue-key>-migcheck-db; P=55441              # optaget port: vælg en anden
docker run --rm -d --name $N -e POSTGRES_USER=multica -e POSTGRES_PASSWORD=migcheck \
  -e POSTGRES_DB=multica -p 127.0.0.1:$P:5432 pgvector/pgvector:pg17
until docker exec $N pg_isready -U multica >/dev/null 2>&1; do sleep 1; done
U="postgres://multica:migcheck@127.0.0.1:$P/multica?sslmode=disable"
sql() { docker exec -i $N psql -U multica -d multica -v ON_ERROR_STOP=1 -tA "$@"; }

# 1. Live-tilstanden: migrer med forrige matas/diamonds, og læg en læser og en invitation ind.
(cd "$PREV/server" && DATABASE_URL=$U go run ./cmd/migrate up) > prev-migrate.log 2>&1
sql <<'SQL'
INSERT INTO "user" (name, email) VALUES ('Vera Viewer', 'viewer-prev@matas.test');
INSERT INTO workspace (name, slug, issue_prefix) VALUES ('Migration check', 'migration-check', 'MIG');
INSERT INTO member (workspace_id, user_id, role)
  SELECT w.id, u.id, 'viewer' FROM workspace w, "user" u
  WHERE w.slug = 'migration-check' AND u.email = 'viewer-prev@matas.test';
INSERT INTO workspace_invitation (workspace_id, inviter_id, invitee_email, role)
  SELECT workspace_id, user_id, 'viewer-invite-prev@matas.test', 'viewer' FROM member WHERE role = 'viewer';
SQL

# 2. Prøve-mergen oven på.
(cd "$NEW/server" && DATABASE_URL=$U go run ./cmd/migrate up) > new-migrate.log 2>&1
grep -c '^  up ' new-migrate.log

# 3. Rækkerne er der stadig, og constraint'erne lukker stadig viewer ind. NOT VALID tjekker ikke
#    gamle rækker, så kun UPDATE og INSERT viser, om viewer stadig er tilladt.
sql -c "SELECT 'viewers=' || (SELECT count(*) FROM member WHERE role = 'viewer') || ' invitations=' || (SELECT count(*) FROM workspace_invitation WHERE role = 'viewer')"
sql -c "SELECT conname || ': ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE conname IN ('member_role_check', 'workspace_invitation_role_check') ORDER BY 1"
sql <<'SQL'
BEGIN;
UPDATE member SET role = 'viewer' WHERE role = 'viewer';
INSERT INTO workspace_invitation (workspace_id, inviter_id, invitee_email, role)
  SELECT workspace_id, user_id, 'viewer-invite-new@matas.test', 'viewer' FROM member WHERE role = 'viewer';
ROLLBACK;
SQL

# 4. Testene mod netop denne database.
cd "$NEW/server"
MULTICA_REQUIRE_DB=1 DATABASE_URL=$U go test ./internal/handler/ -run TestMatasViewerSurvivesAllMigrations -count=1 -v
MULTICA_REQUIRE_DB=1 DATABASE_URL=$U go test ./internal/handler/ -count=1
docker stop $N
```

**Bestået:**
- Punkt 1 og 2 slutter med `Done.`.
- Punkt 3 viser `viewers=1 invitations=1`, og begge constraints indeholder `viewer`. Både
  `UPDATE` og `INSERT` lykkes, og transaktionen slutter med `ROLLBACK`.
- Punkt 4 giver `--- PASS: TestMatasViewerSurvivesAllMigrations` og `ok` uden «SKIPPING».

**Ikke bestået:**
- `violates check constraint "member_role_check"` (eller `…invitation…`) i punkt 3 eller 4: en
  upstream-migration har lukket constraint'en efter 90001. Skriv en ny
  `9xxxx_matas_viewer_role_again` (næste nummer i blokken) med samme indhold som
  `90001_matas_viewer_role.up.sql`. Kør så prøven igen fra en ny database.

**Prøvet 10.12.2026 (MATA-429)** med `PREV` = `fork/matas/diamonds` (`7a5d6b563`) og `NEW` =
`fork/matas/upgrade-v0.14` (`b208b0939`):
- 303 migrationer kørte, og `schema_migrations` har 788 rækker, ingen af dem `457_matas_*` eller
  `458_mcp_*`.
- `viewers=1 invitations=1`, begge constraints med `guest` og `viewer`, og UPDATE og INSERT
  lykkedes.
- `--- PASS: TestMatasViewerSurvivesAllMigrations`, og handler-testene gav `ok` (112 s).
- Mutationstjek: en constraint uden `viewer`, lagt på efter migreringen, fik både punkt 3
  (`UPDATE`) og testen til at fejle.
