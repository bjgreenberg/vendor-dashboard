# CLAUDE.md — vendor-dashboard

Agent guide for this repo. House-wide rules (Conventional Commits, no
Co-Authored-By, push after every commit, squash-merge, secrets in 1Password)
live in the global `~/.claude/CLAUDE.md`; this file is repo-specific.

## What this is

A Cloudflare Worker that polls about 49 SaaS/cloud vendors' public status endpoints
every 15 minutes, writes a snapshot to D1, and serves a dashboard at
`briangreenberg.net/service-status`.

Rewritten in v2.0.0 from a single-file Google Apps Script. The rewrite was
driven by an audit (`docs/audit/2026-07-30-extraction-audit.md`) that found
**four independent sources of false green**.

## The governing rule

**An unverifiable status is `unknown`, never `operational`.**

Every change must preserve this. A green row has to mean something was actually
verified. The audit exists because four separate mechanisms had quietly broken
that promise — and none of them crashed; they all just reported health.

Concretely, fail closed on: null payloads, malformed payloads, unrecognised
status vocabulary, non-200 responses, parse failures, an empty vendor list, and
an empty board.

## Architecture — the one boundary that matters

```
src/engine/   PURE. No Worker/GCP/Apps Script APIs. fetchFn and now() injected.
src/worker/   Cloudflare bindings ONLY.
```

Do not import a platform API into `src/engine/`. That boundary is what makes
every adapter testable against recorded fixtures with no network, and what keeps
a future non-Cloudflare deployment possible.

## Settled decisions — don't re-derive

- **Config is not code.** The vendor list lives in `config/vendors.json`.
  Never hardcode vendors in source.
- **Incidents inform context, never severity.** Deriving status from incidents
  caused errors in *both* directions: missed component-only outages, and marked
  KnowBe4 degraded over an incident about their online store while the vendor's
  own indicator read `none`. On a *scoped* vendor, incident context is further
  filtered to incidents touching the in-scope components — a vendor riding a
  shared status page (SendGrid lives on Twilio's since status.sendgrid.com was
  decommissioned, 2026-08-12) must not display the host page's unrelated
  incidents. An incident naming no components is kept: context informs, never
  votes, and unattributable context could be real. A green row whose shown
  incident has `impact: "none"` in the feed says "Its status page lists this as
  no impact." before the incident text (2026-12-29): the page, not the vendor's
  name, because of rows like SendGrid's. Only on
  green, and only for exactly `none`: KnowBe4's was `major` on a green row.
- **Without a scope, the page indicator always votes — group mode included.**
  Groups are not guaranteed to be the vendor's full roll-up: QuantumWorkplace
  carried a page-wide `maintenance` on an ungrouped third-party leaf while all
  four product groups read operational, and the board showed Operational next
  to "Service Under Maintenance" (truth-check issue #143, 2026-09-21). Group
  mode decides the DISPLAY; it never silences the indicator. On a non-green
  row, the card also lists and names any problem leaf outside every group (the
  Twilio leaf again, worklist #398, 2026-11-30). Until then it read Degraded
  over "none listed as affected". Those leaves never vote; healthy ones stay
  hidden, and scoped vendors are unchanged.
- **A configured scope overrides the vendor's page indicator.** The operator has
  declared what matters. This is what lets Cloudflare read operational while 26
  edge PoPs re-route.
- **A composite row is the worst of its sources' verdicts; displayed
  components never vote** (worklist #203, 2026-10-14). Each source's verdict
  already applies its scope, region lens and page indicator, as it would on
  a row of its own. VA APIs displays groups while only production leaves
  vote, and Statuspage rolls a sandbox leaf's trouble into its group, so a
  displayed group voting painted US Government Degraded beside "All 53 ...
  report healthy". The groups still show their trouble on the card.
- **US vantage point (decision 2026-08-03).** Severity is judged from US
  regions where a vendor publishes them: `scope` picks the voting leaves and
  COMPOSES with `componentLevel: 'group'` (groups display, scoped leaves
  vote; non-US trouble rides as card detail). AWS uses the same policy via
  `scope.regionPrefixes` on region codes parsed from event service keys —
  global/unparseable events keep their vote. Discord uses
  `scope.regionGroups` — a vendor mixing global services with a group of PoPs
  (its Voice group) applies the lens to the geographies only, so API/Gateway
  still vote while Tokyo does not; the page indicator is excluded there for
  the same reason it is in scoped mode (it carries worldwide state). The page
  intro states this.
  An empty scoped selection fails closed to `unknown` — never operational.
- **Cloudflare is scoped to services only** (decision D1) — PoP groups excluded.
- **Microsoft is labelled "Microsoft (Consumer Services)".** That endpoint has no
  Exchange/SharePoint/Entra/Intune/Defender. Never relabel it "Microsoft 365".
- **StatusGator is not used.** Freshdesk, Freshservice and Paylocity are omitted
  entirely because they publish no public endpoint. Do not re-add a row without
  a real data source.
- **Okta has no public JSON API** (all of summary.json, index.json,
  history.atom and history.rss return 401). The adapter parses the incidents the
  page embeds as JSON, via `indexOf` + a linear bracket walk — NOT regex: the
  page is ~347 KB against a 10 ms CPU budget. Measured 0.58 ms.
- **Microsoft prefixes status words with "Service"** — `Service degradation`
  (live 2026-09-01, PR #127), `Service restored` (live 2026-09-03: Copilot's
  resolved incident held the row `unknown` for 9 h because only the bare word
  `restored` was mapped). `consumerSeverity()` in the Microsoft adapter drops
  a leading `service ` and looks up the remainder, so a third variant maps like
  its bare word while an unseen word still fails closed. Do not add per-phrase
  map entries for this; extend the vocabulary with bare words.
- **Microsoft publishes no public per-workload enterprise health.** Verified
  from Microsoft's own feed: `status.cloud.microsoft` reports only when the
  admin centre itself is unreachable. Exchange/Entra/Intune/Defender health is
  tenant-scoped by design. Do not go looking again.
- **OpenAI's summary.json is incomplete; its page JSON is read too.** OpenAI's
  status page is incident.io. The Statuspage-compatible `summary.json` listed
  25 of 37 components on 2026-11-25 and left the Codex group out, so the card
  read Degraded above "all healthy". `componentsUrl` is the page's own JSON
  (`/proxy/status.openai.com`); `adapters/incidentio.js` turns its groups and
  `affected_components` into Statuspage-shaped components, which collectOne
  ADDS to the summary's (never replaces), so the indicator and every summary
  component still vote. An affected id the structure does not list is kept
  (stand-in name, its own status) with a warning; an unseen status word fails
  closed. Perplexity is incident.io too, but its two feeds matched (4 and 4).
- **Docusign is `type: "docusign"`, not statuspage.** `status.docusign.com`
  began 301-redirecting to the `health.docusign.com` HTML shell on 2026-09-01
  (the row failed closed to `unknown`, as designed). The page's real data is two
  client-fetched JSON documents (`…/dynamic/components.json` = the vote,
  `…/dynamic/incidents.json` = advisory `incidentsUrl`; an ACTIVE incident also
  votes). Only three status words exist across both feeds — `available`,
  `performance_degradation`, `service_disruption`; anything else fails closed.
  **Planned events share incidents.json** (`isPlanned` or type
  `maintenance`/`release`; seen 2026-11-25, when three December releases
  marked `service_disruption` painted the row Major outage). Their `impact`
  is a forecast and never votes; a planned event votes `maintenance` while
  `in_progress` or still `scheduled` inside `beginsAt`..`endsAt`, and is
  nothing otherwise (`completed`, `resolved` since 2026-12-08, `canceled`). An unseen planned status, or a scheduled event with an
  unreadable, empty or inverted window, fails closed to `unknown`. A window
  is readable only as strict ISO-8601 with an offset and a real calendar
  instant (`Date.parse` reads "December 8" as 2001 and rolls Feb 31 into
  March). `type` marks an event planned only when `isPlanned`
  is absent. A live planned event also marks the displayed products its
  `components[]` sites roll up to as maintenance, naming the sites
  ("Planned maintenance: NA.C."; "Also in planned maintenance: …" on a product
  that already reads worse), worst-of and display only (2026-12-10:
  Rel 6319 named NA.C under Insight, and the card read Maintenance over
  "none listed as affected"). A site id the tree does not hold marks nothing.
  Roll-up takes the union of `parentId` and `children[]` edges, memoised per
  node, with cycle detection on the recursion path (Copilot caught the
  visited-set version under-reporting shared children on PR #130).
- **Adapters return EVERY component, healthy included** — the dashboard decides
  what to show. Returning only unhealthy ones breaks the expand-all disclosure
  (fixed 2026-07-31; the healthy-path early return had omitted them).
- **404 is NOT retried.** It was once (Microsoft's endpoint measured ~50%
  available on 2026-07-31), but that was a route being decommissioned. The
  retried set is `RETRYABLE_STATUS` in `src/engine/collect.js`.
- **The LAST try waits longer: deadlines are 10 s, 10 s, 25 s** (2026-10-01,
  worklist #129; `LAST_ATTEMPT_PATIENCE = 2.5` x `timeoutMs`). Statuspage's
  hosting sometimes accepts a request and sends 0 bytes; all three 10 s tries
  aborted and vendors read `unknown` for a cycle. Same three tries. Do NOT
  add a "second pass" or a fourth request BEFORE THE BATCH IS WRITTEN: PR
  #158 tried both (re-collect the vendor before the write; a second look at
  the fetch) and review found a lost composite outage, budget and cap
  problems, and misleading outcome logs, for no more patience than this
  gives. (Looking again a minute AFTER the write is a different thing and
  does exist: the re-look bullet below.) Each fetch that answered after a failed
  try logs `fetch_retried_ok` (url, attempt, ms) BEFORE the D1 write; a
  recovered stall leaves no other trace and those `ms` values are the only
  evidence of how long stalls last, so keep the line and its position.
- **A run looks again at its own failed vendors: a minute after the batch,
  then a minute after that look ends**
  (2026-10-02, worklist #129; `lookAgain` in `src/worker/index.js`). After
  the batch is written, the same invocation waits `RELOOK_DELAY_MS` (60 s)
  and re-collects; up to `RELOOKS` (2) times. Invariants:
  - **Who:** vendors in the batch's `run.waitable` whose streak is one check
    old (`readNewStreaks`). The streak condition is the cap: an outage gets
    its re-looks once, at its start. Without it a dead vendor is collected
    three times a cycle for hours. **Nobody** when the batch ran out of
    budget (`collectBatch` returns `[]`). Do NOT add "skip when the whole
    batch failed": Statuspage stalls are correlated and two shards are all
    Statuspage, so that guard skips the case re-looks exist for.
  - **Never a vendor that reads more than one document** (today Coalition,
    Concur, Docusign, Google, Iorad, OpenAI, Stormboard, Zscaler). Two layers:
    `hasExtraDocuments` (config keys) keeps them out of the candidates to
    save requests, and `classifyRelook` refuses any vendor in
    `run.usedExtraDocuments`, which `readExtra` sets on every call. The second
    is the safety and it fails closed: a new adapter that calls `readExtra`
    is excluded with no list to update. The reason was a hole: an extra
    document could answer 200, be empty, and pass for read. Worklist #132
    closed it for every document shape each call site checks (2026-10-02;
    the partial-readings bullet below), so giving these vendors re-looks is
    possible: drop the `usedExtra` clause in `classifyRelook`
    and the filter in `relookCandidates`. It was left out of that PR on
    purpose. Do it as its own change, with its own review.
  - **A re-look only improves a row.** It writes a vendor only when it is in
    neither `run.incomplete` nor `run.usedExtraDocuments`: every source
    verified, one document each. It never writes `unknown`, and a composite that answered
    in part is not written, whether the missing source failed waitably or
    not. The policy is `src/engine/relook.js` (pure; keep it out of the
    Worker, per the engine/worker boundary above).
  - **Extra documents go through `readExtra` in `collectOne`.** It is the one
    place that fetches a component list, catalogue, data-centre or cloud
    document; it checks `res.ok`, parses, asks the call site's `usable`
    whether the document holds a reading, and on ANY failure records the
    vendor in `incomplete`. Do not add another hand-rolled fetch-and-ignore
    block: six of them, each swallowing its failure, are why a partial
    reading used to look like a full one.
  - **State stays in the run's memory.** Do NOT rebuild this as a queue in D1
    read by later runs: PR #160 tried that (candidate rows, a claim counter,
    a migration) and three review passes found a lost update, a double claim
    and a starved queue. In-run, none of those can happen.
  - **`waitable` and `incomplete` are decided in the engine**, from the
    failure itself. Do not classify failures by reading `warnings` text.
  - **The re-look's write is `stampRun: false` and passes no `knownVendors`.**
    `run_meta.checked_at` means "a batch was collected" and `/health` reads
    it; a prune from a run that has waited minutes could use a vendor list a
    deploy has changed.
  - **Shared `collectLogged` and `selfMonitor`** keep the batch and the
    re-looks from drifting; re-looks pass `batch: false`, which skips the
    unknown-rate alert and the `collection_warning` lines (both would only
    repeat the batch). `lookAgain` then logs the warnings of the vendors it
    GAVE UP on, tagged `relook: true`: that reason is new, and the row still
    carries the batch's.
  - **A waitable vendor that gets no re-look is logged**, once, on
    `relook_skipped` (`multi_document`, `no_new_streak`). Keep it: without
    it "left out on purpose" and "the run ended during its wait" look the
    same in the logs. `no_new_streak` covers both "already unknown before
    this batch" and "its row is not unknown" (a multi-feed vendor with one
    feed stalled and another reporting trouble). Not logged for a
    budget-exhausted batch, a batch whose write threw, or a failed streak
    read (that `relook_failed` names every waitable vendor of the batch).
  - **`waitable` statuses are 500 to 599, 408 and 425.** Not 429, and not a
    code above 599 (a block, refused on purpose).
  - **No `fallbackUrls` on a vendor that reads data centres or clouds**
    (Concur, Zscaler; a config test pins it). A fallback is the same feed at
    another address, so its document would be reused as the first data
    centre or cloud. PR #162 first tried discarding it and fetching the
    first URL again; review showed that could lose the only reading of US2.
  - It never rejects. A look that throws logs `relook_failed` at ERROR
    (vendors and look) and the next look tries again; a batch that throws
    takes no re-look; a budget-exhausted re-look writes nothing, logs the
    vendors as `not_checked` and ends the re-looks.
  One word everywhere: `lookAgain`, `RELOOKS`, `relook_complete`,
  `relook_failed`, `relook: true`. A run with re-looks lasts up to ~4 min
  (15 min is the platform limit), and its logs arrive when it ends. Tests drive the waits with fake timers
  (`settle()` in `test/worker/scheduled.test.js`); do not add an env knob.
- **A vendor read only in part keeps its verified status and SAYS SO**
  (worklist #132, Brian's decision 2026-10-02). Eight vendors read more than
  one document. When an extra one fails, or answers and holds nothing:
  - The row keeps the status that was verified. `collectOne` puts a note
    FIRST in the record's warnings, written for a reader ("1 of 4 data
    centres could not be read (EU2). The status shown is from the other
    3."); the dashboard shows a record's first warning on the card as it
    stands, so do not word it for operators and do not let
    `humanizeWarning` swallow it.
  - A missing data centre (Concur) or cloud (Zscaler) is an `unknown`
    component that does NOT vote. For Concur the collector passes
    `unreadDataCenters` and the adapter appends them after the severity is
    decided.
  - **A data centre in config `dataCenters` that holds no reading is an
    `unknown` VOTE** (Concur: US2, the US vantage point; `dataCenters` means
    "must be read" for `concur-status`). The row cannot read green or
    maintenance from the others. It is NOT a veto: anything worse that was
    verified where a data centre WAS read (trouble there, a displayed banner
    beside it) outranks unknown and shows, with the collector's note naming
    US2. With NO data centre read the adapter returns unknown before it
    looks at the banner (older code, left alone; issue #164). The first draft
    forced the row to `unknown` and dropped the components; review showed
    that hid a verified EU outage. Worst wins, as it does for a vendor of
    several feeds. When the row IS unknown for this reason the card says
    only that (no "Affected: ..." line under an Unknown badge).
    **This covers US2 answering 200 with nothing in it. US2 is also the
    first document: if its fetch fails outright the row is `unknown` and no
    other data centre is asked**, exactly as for any vendor's first
    document. That is fail-closed and was left alone.
  - **`usable` is REQUIRED on every `readExtra` call and has no default.** A
    document that answers 200 and is empty is the failure nobody notices
    (`{"success":true}`, `{"components":[]}`, Instatus group headers only).
    **`usable` judges the DOCUMENT, never each entry.** PR #163 tried
    `incidents.every(has a status)` for Docusign; review showed one bad old
    incident then threw away the whole list, an active outage with it. A bad
    ENTRY is the adapter's job, and it fails that entry closed while keeping
    the rest: a Docusign incident with no status is an `unknown` vote plus
    ONE warning with a count and none of the vendor's words (a title holding
    "timed out" or "not found" would be rewritten by `humanizeWarning`); a
    SorryApp component with no name shows as `Unnamed component`; a Concur
    status word nobody knows is `unknown` plus a warning. Not covered: an
    Instatus list with a `null` entry still throws (row unknown), and
    SorryApp components vote only while the page reads operational. `isReadableZscalerCloud` is the same function the Zscaler
    adapter uses; `isReadableConcurDoc` lives beside the Concur adapter,
    which shows whatever the collector tells it was unread, so the card's
    count and the unknown components cannot disagree.
  - Google's product list only supplies names (`part` is `null`): recorded
    in `incomplete`, no note on the card.
  - **Concur's banner is fetched for `concur-status`** and a displayed banner
    floors the row at `degraded` (maintenance included, and a row that would
    be unknown only for an empty US2); the card shows the banner's English
    text after any affected services, cut to 300 characters (cut to 1,000
    BEFORE `toPlainText`, which is quadratic on runs of `<`). With no service
    in trouble the heading is "Concur is investigating a possible issue" only
    when the text shown says so in the present tense, else "Concur has posted
    a notice" (2026-12-29): the banner is free text. "Concur is" must start a
    sentence or follow a label, or "the provider used by SAP Concur is
    investigating" would count. Before the banner was fetched here, it
    was fetched only
    for the retired `concur` type, so the floor never fired in production.
    The predicate is `typeof data.display === 'boolean'` because the adapter
    tests `=== true`: a string `"true"` must count as unread, not as "off".
  - Not chosen: `unknown` whenever anything is missing (it would have hidden
    a verified outage behind a failed component list), and a majority rule
    for Zscaler (7 of 8 clouds unread still shows the one that was read,
    with the count on the card).
- **The retry budget is 20, not 10** (2026-10-01). Shards 7 and 9 hold seven
  and eight feeds and Statuspage stalls are correlated; at 10 the second
  tries ate the budget and most feeds never reached the patient third try.
- **Retries share a run-wide budget** — the Workers *free* plan caps subrequests
  at 50 per invocation; 34 vendors retrying twice would be 102.
- **Collection is SHARDED: 15 shards on a `* * * * *` (every-minute) cron**
  (each vendor still refreshed every 15 min — `shards × cron interval` IS the
  refresh promise on the page). Two free-plan ceilings forced this originally
  (50 subrequests, then the 10 ms CPU cap that stopped collection for 3.5 h on
  2026-08-01). **Workers Paid since 2026-08-02** (30 s CPU, 1,000 subrequests)
  removed the hard limits; sharding is retained deliberately — tiny
  invocations, per-vendor blast-radius isolation, battle-tested. One shard
  covers ~3 vendors; expensive vendors (AWS, IBM, Oracle, Concur, NetSuite)
  stay pinned to separate shards in config. `wrangler.jsonc` declares
  `limits.cpu_ms` on purpose: a plan lapse fails the deploy loudly.
  - `CRON_EVERY_MINUTES` in `src/worker/index.js` **must** match
    `triggers.crons`. Shard rotation is derived from the clock; a mismatch
    silently starves some shards forever.
  - **Never `DELETE FROM snapshot` wholesale** — a sharded run must delete only
    the vendors it checked, or it wipes the other two thirds of the board.
  - `run_meta` counts are computed **in SQL from the snapshot table**, not from
    the run: a shard only knows its own third.
- **The subrequest budget meters `fetchFn` itself**, not each call site.
  Metering call sites was the original defect: retries were counted while base
  attempts, fallbacks and advisory second calls were not, so nothing bounded the
  run. Wrapping the injected function means a new fetch site cannot escape it.
- **Budget exhaustion is an operator fault and must read as one.** It presented
  as 17 simultaneous vendor outages; nothing distinguished "we stopped asking"
  from "they are down". `run.budgetExhausted` and a leading `collector:` warning
  now make that explicit.
- **The truth check is a SECOND OPINION, not a second adapter.**
  `scripts/truth-check/rules.mjs` reads each vendor's own verdict the dumbest
  way that vendor offers (page indicator; in-scope component states; an
  incident with no `end` for Google) by a code path that shares nothing with
  `src/engine/`, and files an issue when the board renders `operational`
  against it. Do not import an adapter or `severity.js` into it — shared code
  shares bugs, and the check exists to catch the adapter being wrong (Google
  2026-08-28). Open incidents on Statuspage vendors are evidence there, never a
  vote, for the same reason they never vote in the engine. A platform the rule
  cannot read is `uncovered`, stated on the stamp — never guessed.
- **Never a bare word match on HTML.** Finding H6 was
  `/\boperational\b/.test(html)` against a whole document. Parse structure and
  fail closed.

## Gates — all must be green before merge

One workflow file per gate under `.github/workflows/` (each with its own live badge), all on every PR and push to `main`:

- `test` — `scripts/typecheck.sh` (mypy --strict over every `.py` file, set
  by `files = .` in `setup.cfg`; the script pins mypy and Pillow, since there
  is no Python requirements file) + `npm ci` + the full vitest suite with
  per-file coverage floors + `wrangler deploy --dry-run` build check +
  `npm audit --audit-level=high`
  (don't cite a test count here — it drifts; `npm test` prints the current one)
- `lint` — `npx eslint .` (required)
- `secret-scan` — gitleaks over full history and working tree
- `cff-validate` — `CITATION.cff` against the CFF schema
- `docs-render` — every Mermaid block renders (needs Docker; OrbStack locally)
- `perf` — per-shard parse-cost REGRESSION gate (required): fails a PR when a
  shard's parse exceeds a 150 ms envelope — the 23.3 MB-feed class of mistake
  — long before the paid plan's 30 s ceiling would care. CI-runner numbers
  read ~3–4x hotter than Apple-silicon local runs; the envelope accounts for
  that.

Run `npm test` locally before pushing. Every adapter is pinned against a
recorded payload in `test/fixtures/` — that is the gate that would have caught
H1, H6 and H7 before they shipped. Human-facing contribution rules live in
CONTRIBUTING.md; this file carries the agent-specific operating detail.

## Verifying a deploy — read the RIGHT log stream

`wrangler tail --status=error` shows **exceptions only**. The whole design of
this collector is to *fail closed without throwing*, so a run where every fetch
fails produces a clean board of `unknown` rows and an empty error tail. On
2026-07-31 that exact combination was used to declare the service healthy while
17 vendors were starving.

To actually verify a collection:

```sh
# 1. The collector's own verdict, unfiltered — NOT --status=error.
npx wrangler tail --format=json | grep -E 'collection_(complete|alert)|fetch_retried_ok|relook_(complete|skipped)'
# 2. The board's aggregate state, over more than one cron cycle.
curl -s https://briangreenberg.net/service-status/api/status \
  | python3 -c "import sys,json;from collections import Counter;d=json.load(sys.stdin);print(Counter(r['severity'] for r in d['records']))"
# 3. Freshness, machine-readable: 200 while the snapshot is <45 min old,
#    503 when collection has stopped or D1 is unreachable. This is what the
#    external dead-man monitor probes.
curl -sf https://briangreenberg.net/service-status/health
```

A single green reading right after a deploy proves nothing: the failure was
intermittent and cycle-dependent. Watch at least one full 15-minute cycle
(three shards) before calling it good.

Persistent unknowns are also machine-watched: the Worker tracks
consecutive-unknown streaks in D1 (`vendor_health`), `/api/status` exposes
them as `unknownSince`, and the endpoint-rot watchdog
(`.github/workflows/endpoint-rot-watchdog.yml`, every 2 h) files an
`endpoint-rot` issue with a probe-based diagnosis once a vendor passes 6 h —
and closes it on recovery. Check open `endpoint-rot` issues before manually
diagnosing a stuck-unknown vendor; the diagnosis is likely already filed,
and where `ANTHROPIC_API_KEY` is configured the fix-proposal workflow may
already have a draft PR open against it (label-triggered; treats issue
content as data; draft-only — a human merges).
Streak semantics are deliberate: budget-exhausted runs neither start nor
clear streaks (operator fault, not vendor rot), and the knownVendors prune
clears streaks of removed vendors — do not "fix" either.

## Deployment gotchas

- ⚠️ **Deploys take 20–30 s to propagate.** Testing sooner yields convincing
  false 404s on correctly-configured paths. Cache-busting does not help — it is
  not caching. This cost three false debugging rounds on 2026-07-31.
- ⚠️ **Never declare `custom_domain` in `wrangler.jsonc`.** Wrangler skips the
  changeset preview and force-overrides DNS when stdout is not a TTY — on the
  zone the live site depends on. Routes are declared with `zone_name`.
- The `limits` block in `wrangler.jsonc` is **paid-plan only**, and it is
  declared on purpose (Workers Paid since 2026-08-02): if the plan lapses,
  the next deploy fails loudly instead of collection reverting to 10 ms kills.
- `scripts/render-diagrams.sh` must stay **bash 3.2 compatible** (no `mapfile`;
  guard empty-array expansion under `set -u`) — stock macOS bash bit this on
  2026-07-10; CI's bash 5 hides it.

## Local environment note

`Apple` may report `unknown` when collecting from a host with **no IPv6
egress**: Node's fetch tries AAAA first, and Apple is the only configured
vendor publishing AAAA records. It resolves correctly from Cloudflare's
network. Do not "fix" the Apple adapter for this.

Machine-specific notes (shell aliases, host names) live in the maintainer's
gitignored `AGENTS.md`, not here.

## Releases

Automated by release-please; never hand-tag. Commit type drives the bump
(`feat:` minor, `fix:` patch, `feat!:`/`BREAKING CHANGE` major; `docs:`/`chore:`
cut no release). Version lives in `package.json`, `.release-please-manifest.json`
and `CITATION.cff` (annotated) — all bumped together by the tooling.

## Repository status

Visibility and the go-public checklist live in README → *Going public* — check
there rather than assuming; this file does not track visibility.

`main` is protected by a **ruleset** (`main-protection`): PR-only, squash-only,
linear history, **required signatures**, no force pushes or deletion, and six
required status checks (`test`, `lint`, `perf`, `docs-render`, `cff-validate`,
`secret-scan`). **Required approvals are 0** (fleet solo-maintainer standard,
2026-08-04): an author cannot approve their own PR, so a 1-approval rule in a
one-human repo is only ever satisfiable by admin bypass — the checks are the
merge gate. Repo admins hold an always-bypass grant for break-glass. Re-raise
approvals to 1 when a second contributor exists (go-public checklist).

Note the two different APIs: protection here is a RULESET —
`repos/{o}/{r}/rulesets` — and the classic
`repos/{o}/{r}/branches/main/protection` endpoint returns 404 "Branch not
protected". Checking only the classic API will tell you the branch is
unprotected when it is not (this bit OpenSSF Scorecard too; see the dismissed
Branch-Protection alert). CodeQL code scanning and OpenSSF Scorecard both
upload to the Security tab; triage alerts to zero — fix or dismiss with a
written reason, never ignore.

## Contact

Security reports: GitHub private security advisory only (see SECURITY.md).
Do not add a maintainer email address anywhere in this repository — the
GitHub advisory/issue system is the sole contact channel by explicit
maintainer decision (2026-08-02).
