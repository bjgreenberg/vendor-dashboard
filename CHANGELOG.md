# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Note on versioning.** v1.1.0 was the last release of the Apps Script line.
> The rewrite is v2.0.0 and is cut by release-please from the `feat!` commit
> that landed it — the release-please manifest deliberately reads `1.1.0`,
> because that is the last version actually released. It briefly read `2.0.0`,
> which made the tooling propose 3.0.0 and would have skipped a version number
> that has no artifact behind it.
>
> **Note on history.** Git history was squashed at v2.0.0. The prior 1.x line
> was a single-file Google Apps Script implementation; its source is preserved
> outside this repository (in its original internal deployment) and in a
> verified `git bundle` backup. Entries below start at the rewrite. Everything
> from here forward is append-only.

## Unreleased

### Added
- **The site header's Cloud Status link** (2026-12-30), copied from briangreenberg.net's header and marked as the
  current page here. It shows the same mark as the heading. Its styles are in the site's `site.css`, so the site ships
  first. The page is still titled "Is It Down?".

### Changed
- **ws 8.23.1 → 8.23.4** (2026-12-30), a development dependency that comes in through wrangler's miniflare. Two
  high-severity denial-of-service advisories (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr) failed the audit step on every
  PR. The `miniflare` override now asks for `^8.23.4`. The deployed Worker does not include ws.
- **Dependabot version updates wait 7 days** (worklist #286, Brian 2026-12-06: "Yes, 7 day floor everywhere"). Every `package-ecosystem` entry in `.github/dependabot.yml` gets `cooldown: default-days: 7`, so a release must be 7 days old before Dependabot proposes it. Security updates are not delayed by this setting: GitHub applies `cooldown` to version updates only.

### Fixed
- **Static icons are hardened as documents, not just images.** Vendor marks
  are Workers static assets, served before the Worker runs, so the Worker's
  nonce CSP never applied to them and `public/_headers` set none. Every
  static file under `/service-status/` now carries its own locked-down CSP
  (`default-src 'none'`, inline styles and `data:` images only,
  `frame-ancestors 'none'`, `sandbox`), and `fetch-logos.mjs` refuses an SVG
  with script, event handlers, embedded documents or external references
  (new pure check `scripts/svg-active-content.mjs`). A refused SVG keeps the
  existing mark, and the script re-checks `assets/icons` before mirroring.
  No shipped icon was affected: all 11 current SVGs pass the check. Pinned by
  `test/scripts/svg-active-content.test.js` and
  `test/worker/static-headers.test.js`.
- The endpoint-rot **fix-proposal job never ran for a real watchdog issue**
  (#97, #129, #135 — only the hand-labelled August rehearsals): GitHub raises
  no workflow runs for events created with the built-in token, and the
  watchdog files its issues with that token. The watchdog now dispatches
  `endpoint-rot-fix-proposal.yml` by issue number right after filing
  (`actions: write`, non-fatal); the proposal gains `workflow_dispatch` and
  its gate re-reads the named issue (open, not a PR, labelled `endpoint-rot`)
  on both routes. A `rehearse_issue` input on the watchdog proves the hand-off
  on demand.
- Perplexity read **Unknown** from 2026-09-10 4:37 PM CDT: the vendor left
  Instatus for incident.io and `status.perplexity.com/summary.json` began
  answering 404 (endpoint-rot watchdog issue #135, filed at the 6-hour mark
  as designed). incident.io serves a Statuspage-compatible v2 API, so the row
  is repointed to `api/v2/summary.json` under the generic `statuspage`
  adapter, with the live payload recorded as `test/fixtures/Perplexity-statuspage.json`
  and a config assertion so the repoint cannot silently regress. Coalition
  (Control) is now the only Instatus vendor.
- Dependency audit back to zero (qa-lane dep-audit, 2026-09-09): `vitest` +
  `@vitest/coverage-v8` 4.1.10 → 4.1.11 in lockstep (GHSA-82fw-gwwq-j7x9,
  `@vitest/mocker` path traversal); npm `overrides` raise the floor of
  `sharp` to `^0.35.4` under `miniflare` only (GHSA-rgj7-g3m4-5g8c; the newest
  miniflare still ships 0.35.2) and of `qs` to `^6.16.0` under
  `typed-rest-client` only (GHSA-x5fp-wj9c-mxmx, GHSA-4mjr-xmp4-gh2g via
  `@stryker-mutator/core`). Scoped, not global, so a future runtime dependency
  is never constrained by them. All three chains are dev tooling; the Worker
  bundle is unchanged. Drop the overrides once upstream moves.

## [2.6.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.5.0...v2.6.0) (2027-01-02)


### Features

* **openai:** read the incident.io page JSON so the card names Codex ([#210](https://github.com/bjgreenberg/vendor-dashboard/issues/210)) ([15704b7](https://github.com/bjgreenberg/vendor-dashboard/commit/15704b760f7e3d28312e7eb50824745a0fab193b))
* **page:** a Reload button beside the headline ([#196](https://github.com/bjgreenberg/vendor-dashboard/issues/196)) ([df5834b](https://github.com/bjgreenberg/vendor-dashboard/commit/df5834bd097ea037c35a44ce5516c49a25387671))
* **page:** draw the status-list mark beside the "Is It Down?" heading ([#191](https://github.com/bjgreenberg/vendor-dashboard/issues/191)) ([b31b3b3](https://github.com/bjgreenberg/vendor-dashboard/commit/b31b3b39cc2edc7a9625dea7458253d7c0a7d68e))
* **page:** give the board its own tab icon and a share card with its mark ([#192](https://github.com/bjgreenberg/vendor-dashboard/issues/192)) ([4c5c257](https://github.com/bjgreenberg/vendor-dashboard/commit/4c5c2578dd7cae71c2c31dacf2d8f87a6f65ab49))
* **page:** rename the board "Is It Down?" and shorten the intro ([#190](https://github.com/bjgreenberg/vendor-dashboard/issues/190)) ([9c911ea](https://github.com/bjgreenberg/vendor-dashboard/commit/9c911ea44721f57a5d240d5505fd1749aba2dc8d))
* show the site's Cloud Status link in the header; bump ws for two advisories ([#245](https://github.com/bjgreenberg/vendor-dashboard/issues/245)) ([e59f023](https://github.com/bjgreenberg/vendor-dashboard/commit/e59f0237de7eaf6b6a56b2775aff943654cddd6d))
* **truth-check:** alert when a vendor's feed stays unreadable, and log why ([#197](https://github.com/bjgreenberg/vendor-dashboard/issues/197)) ([0e05100](https://github.com/bjgreenberg/vendor-dashboard/commit/0e05100a1c3711873927b7825e8f9bfcaa75cf5b))
* **truth-check:** one script, two runners — hume hourly as primary, GitHub cron as backstop ([#145](https://github.com/bjgreenberg/vendor-dashboard/issues/145)) ([357fd05](https://github.com/bjgreenberg/vendor-dashboard/commit/357fd050ec840c9298667330bccf4b2be0daef9c))
* **truth-check:** say what "36 of 49" means and name the unchecked vendors ([#150](https://github.com/bjgreenberg/vendor-dashboard/issues/150)) ([6276fb7](https://github.com/bjgreenberg/vendor-dashboard/commit/6276fb7fc8ae2f074dbe14101b5ae061a4e1a54c))
* **truth-check:** second opinions for the 13 uncovered vendors (49 of 49) ([#152](https://github.com/bjgreenberg/vendor-dashboard/issues/152)) ([69b8496](https://github.com/bjgreenberg/vendor-dashboard/commit/69b8496bd312931edd34d4149480f2cc56a601c6))
* **worker:** /service-status/llms.txt and the page as Markdown (index.md) ([#154](https://github.com/bjgreenberg/vendor-dashboard/issues/154)) ([c80ba96](https://github.com/bjgreenberg/vendor-dashboard/commit/c80ba96190bc155e7aaadc638dda928254d13811))
* **worker:** count AI-crawler fetches of /service-status/llms.txt and index.md ([#156](https://github.com/bjgreenberg/vendor-dashboard/issues/156)) ([6a2fad4](https://github.com/bjgreenberg/vendor-dashboard/commit/6a2fad430c1db44b82fa4a7cc767f322c02b00ab))


### Bug Fixes

* American spelling on the board; the watchdog's Slack line names its diagnosis ([#203](https://github.com/bjgreenberg/vendor-dashboard/issues/203)) ([c048c25](https://github.com/bjgreenberg/vendor-dashboard/commit/c048c25281329d5764ee02ac43b890b77cb0a665))
* **azure:** read "Service degradation" and trust incident posts between updates ([#151](https://github.com/bjgreenberg/vendor-dashboard/issues/151)) ([4d4507f](https://github.com/bjgreenberg/vendor-dashboard/commit/4d4507f4aa59e93b826dc4025ba32d6c801fbd08))
* **cards:** say what Concur's banner means, and why a green card shows an incident ([#242](https://github.com/bjgreenberg/vendor-dashboard/issues/242)) ([0008561](https://github.com/bjgreenberg/vendor-dashboard/commit/0008561f4793ff77273f657c454716443a2afaf2))
* **composite:** a row in maintenance is headed "Planned maintenance" ([#228](https://github.com/bjgreenberg/vendor-dashboard/issues/228)) ([6a15f7e](https://github.com/bjgreenberg/vendor-dashboard/commit/6a15f7e5926b74d6fc63e45a4df51ed507aa34c3))
* **concur:** map the "disruption" status word to partial outage (watchdog [#200](https://github.com/bjgreenberg/vendor-dashboard/issues/200)) ([#202](https://github.com/bjgreenberg/vendor-dashboard/issues/202)) ([b66ee0c](https://github.com/bjgreenberg/vendor-dashboard/commit/b66ee0c03e3629973132eded7d96adea7cdf599b))
* **deps:** lockfile moves fast-uri, undici and brace-expansion past their advisories ([#149](https://github.com/bjgreenberg/vendor-dashboard/issues/149)) ([cf7d6d1](https://github.com/bjgreenberg/vendor-dashboard/commit/cf7d6d11ffde64981b835e05817dc081fcc99d17))
* **deps:** patch the four open dev-tool advisories (vitest 4.1.12, minimatch 11) ([#226](https://github.com/bjgreenberg/vendor-dashboard/issues/226)) ([efb544a](https://github.com/bjgreenberg/vendor-dashboard/commit/efb544a7af3e2017ebceac61fd13e5643bb8bf44))
* **docusign:** a live planned event marks the product it names ([#227](https://github.com/bjgreenberg/vendor-dashboard/issues/227)) ([3684122](https://github.com/bjgreenberg/vendor-dashboard/commit/3684122291ecfa86ee98152fbba5ceb08ac5ba52))
* **docusign:** a planned event marked resolved is over, not an unknown word ([#223](https://github.com/bjgreenberg/vendor-dashboard/issues/223)) ([#224](https://github.com/bjgreenberg/vendor-dashboard/issues/224)) ([3150d71](https://github.com/bjgreenberg/vendor-dashboard/commit/3150d714d5bf2ea358cf8e5c173dc81a29f42afd))
* **docusign:** planned events vote maintenance only while running ([#208](https://github.com/bjgreenberg/vendor-dashboard/issues/208)) ([29614dc](https://github.com/bjgreenberg/vendor-dashboard/commit/29614dc01899240562f8aa788eec108f04951c74))
* **engine:** a composite row's displayed components no longer vote ([#171](https://github.com/bjgreenberg/vendor-dashboard/issues/171)) ([f35a793](https://github.com/bjgreenberg/vendor-dashboard/commit/f35a793e55586fb9c6dd1c8536addeeea021886a))
* **engine:** a vendor read only in part keeps its status and says so ([#163](https://github.com/bjgreenberg/vendor-dashboard/issues/163)) ([4f0eae3](https://github.com/bjgreenberg/vendor-dashboard/commit/4f0eae3889a0aa37a8315535348a69c6c141e335))
* **engine:** make the last try at a status feed patient (10 s, 10 s, 25 s) ([#158](https://github.com/bjgreenberg/vendor-dashboard/issues/158)) ([678866c](https://github.com/bjgreenberg/vendor-dashboard/commit/678866c5c3c8d3b13512fef41db8d7dfd25bd571))
* **page:** credit the status page on no-impact cards, tighten Concur's heading, allow the web manifest ([#243](https://github.com/bjgreenberg/vendor-dashboard/issues/243)) ([9b1784a](https://github.com/bjgreenberg/vendor-dashboard/commit/9b1784aa461cb9a756a3772e4b4a7a5f9f53a00b))
* **page:** keep the footer's copyright year current ([#247](https://github.com/bjgreenberg/vendor-dashboard/issues/247)) ([81f8785](https://github.com/bjgreenberg/vendor-dashboard/commit/81f8785d6f51eed4d829d75764cde5e784751d0b))
* **render:** a row that is not green never says "all healthy" ([#209](https://github.com/bjgreenberg/vendor-dashboard/issues/209)) ([e9ec8c9](https://github.com/bjgreenberg/vendor-dashboard/commit/e9ec8c94827f71ab340d022f23650023f1eb64ea))
* **security:** CSP for static icons; fetch-logos refuses active SVG content ([#176](https://github.com/bjgreenberg/vendor-dashboard/issues/176)) ([b35bf46](https://github.com/bjgreenberg/vendor-dashboard/commit/b35bf46575f5ce620884625be60945c217916b03))
* **sendgrid:** scope the card to the renamed US components after Twilio's 2026-12-01 rename ([#221](https://github.com/bjgreenberg/vendor-dashboard/issues/221)) ([bece0b2](https://github.com/bjgreenberg/vendor-dashboard/commit/bece0b23639b39b6e1ba87f27441c354b87aea26))
* **statuspage:** a scoped vendor's description speaks only for its scope ([#212](https://github.com/bjgreenberg/vendor-dashboard/issues/212)) ([be6dfaa](https://github.com/bjgreenberg/vendor-dashboard/commit/be6dfaa3495c7b4b3c1413863bc967daa9ee174f))
* **statuspage:** name the ungrouped component behind a group-mode badge ([#215](https://github.com/bjgreenberg/vendor-dashboard/issues/215)) ([fdfb70a](https://github.com/bjgreenberg/vendor-dashboard/commit/fdfb70a0ad8de2dbed77077d2d9f8cc8d26f784c))
* **truth-check:** a dark feed keeps its alert open beside a sibling in trouble ([#237](https://github.com/bjgreenberg/vendor-dashboard/issues/237)) ([084f63d](https://github.com/bjgreenberg/vendor-dashboard/commit/084f63de06ab1cdbc7dc0a17af6248f04b48d360))
* **truth-check:** a stamp that confirmed no row is never hidden as clean ([#195](https://github.com/bjgreenberg/vendor-dashboard/issues/195)) ([efa1145](https://github.com/bjgreenberg/vendor-dashboard/commit/efa1145fefe4f345116362add1dce9db01b6ff8e))
* **truth-check:** rotate the log by renaming it to .1 so a log shipper never re-reads it ([#200](https://github.com/bjgreenberg/vendor-dashboard/issues/200)) ([#166](https://github.com/bjgreenberg/vendor-dashboard/issues/166)) ([506b038](https://github.com/bjgreenberg/vendor-dashboard/commit/506b038863e2693ab6abbe467480b5aa92ff0017))
* **worker:** link the site's assets by content hash so a site fix reaches the page ([#153](https://github.com/bjgreenberg/vendor-dashboard/issues/153)) ([5040c97](https://github.com/bjgreenberg/vendor-dashboard/commit/5040c97d817938719f17755cc78aac45ae18b29b))
* **worker:** look again a minute later at a vendor whose status fetch failed ([#160](https://github.com/bjgreenberg/vendor-dashboard/issues/160)) ([93198a7](https://github.com/bjgreenberg/vendor-dashboard/commit/93198a7628d10e3f035babfe033e505effde612e))
* **worker:** re-look follow-ups from the reviews of [#160](https://github.com/bjgreenberg/vendor-dashboard/issues/160) ([#162](https://github.com/bjgreenberg/vendor-dashboard/issues/162)) ([ad2c801](https://github.com/bjgreenberg/vendor-dashboard/commit/ad2c8013d414a115b6c42b1696ddbba8cc56429d))

## [2.5.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.4.0...v2.5.0) (2026-09-22)


### Features

* **truth-check:** verify the board against the vendors' own feeds, stamp it, and never ship a shrunken logo manifest ([#34](https://github.com/bjgreenberg/vendor-dashboard/issues/34)) ([#132](https://github.com/bjgreenberg/vendor-dashboard/issues/132)) ([0f7f583](https://github.com/bjgreenberg/vendor-dashboard/commit/0f7f583aa04fea8640ea3d6c742b7f282ef9c58d))


### Bug Fixes

* **deps:** dep-audit back to zero — vitest pair 4.1.11, overrides sharp ≥0.35.4 and qs ≥6.16.0 ([#134](https://github.com/bjgreenberg/vendor-dashboard/issues/134)) ([f5566ce](https://github.com/bjgreenberg/vendor-dashboard/commit/f5566ce72bc97915ccd6542faba78ec9bcc8b5a7))
* **docusign:** switch to health.docusign.com feeds after Statuspage retirement ([#130](https://github.com/bjgreenberg/vendor-dashboard/issues/130)) ([e66d521](https://github.com/bjgreenberg/vendor-dashboard/commit/e66d52165f722a1ad05eee5d00265d7aab339776))
* **google:** an open SERVICE_INFORMATION incident is a live incident, not a cleared one ([#123](https://github.com/bjgreenberg/vendor-dashboard/issues/123)) ([3396128](https://github.com/bjgreenberg/vendor-dashboard/commit/33961288abb11306de8ede3938c3bf63b6b5b0c6))
* **google:** one title, one description, a short component line — and no markdown markers ([#124](https://github.com/bjgreenberg/vendor-dashboard/issues/124)) ([f9c1825](https://github.com/bjgreenberg/vendor-dashboard/commit/f9c1825163a2e768ca5f44970b07f4eeaa33ae5c))
* harden workflows — persist-credentials: false on every checkout ([#122](https://github.com/bjgreenberg/vendor-dashboard/issues/122)) ([3083a1b](https://github.com/bjgreenberg/vendor-dashboard/commit/3083a1b458c6d903e7cf3a1ca57cb90ac8a2571a))
* **microsoft:** map 'Service degradation'; watchdog survives composite vendors ([#127](https://github.com/bjgreenberg/vendor-dashboard/issues/127)) ([4cef58b](https://github.com/bjgreenberg/vendor-dashboard/commit/4cef58bd4826bb821b5b50ba51b913ec429863d9))
* **microsoft:** map 'Service restored' — drop the 'Service ' prefix before vocabulary lookup ([#131](https://github.com/bjgreenberg/vendor-dashboard/issues/131)) ([f34827d](https://github.com/bjgreenberg/vendor-dashboard/commit/f34827dafee60fb48dc5fac4f830b67a6ea33ce3))
* **microsoft:** staleness only distrusts operational claims ([#128](https://github.com/bjgreenberg/vendor-dashboard/issues/128)) ([d81a3ac](https://github.com/bjgreenberg/vendor-dashboard/commit/d81a3ac8619353d89eed51390f7311fd9cacff21))
* **mutation:** fail the gate on a mutant Stryker never judged ([#140](https://github.com/bjgreenberg/vendor-dashboard/issues/140)) ([aca53e0](https://github.com/bjgreenberg/vendor-dashboard/commit/aca53e0dab926f351cf735ecf9b8dfacfbca25b9))
* nosemgrep annotation on the deliberate TLS-diagnostic probe ([#120](https://github.com/bjgreenberg/vendor-dashboard/issues/120)) ([6f236d2](https://github.com/bjgreenberg/vendor-dashboard/commit/6f236d2776f6c7f5ccddf4a26140b2b29f1a5027))
* **perplexity:** repoint to incident.io's Statuspage-compatible API after summary.json went 404 ([#135](https://github.com/bjgreenberg/vendor-dashboard/issues/135)) ([#136](https://github.com/bjgreenberg/vendor-dashboard/issues/136)) ([d3d9569](https://github.com/bjgreenberg/vendor-dashboard/commit/d3d9569b8da167470128d336dac65ea45c367748))
* **statuspage:** let the page indicator vote in unscoped group mode — a vendor-wide maintenance the groups do not carry (truth-check [#143](https://github.com/bjgreenberg/vendor-dashboard/issues/143)) ([#144](https://github.com/bjgreenberg/vendor-dashboard/issues/144)) ([2e0fd98](https://github.com/bjgreenberg/vendor-dashboard/commit/2e0fd986ad5f8adf401b83415600766bf72f6112))
* **watchdog:** dispatch the fix proposal explicitly — GITHUB_TOKEN-filed issues never fired its label trigger (worklist [#67](https://github.com/bjgreenberg/vendor-dashboard/issues/67)) ([#137](https://github.com/bjgreenberg/vendor-dashboard/issues/137)) ([197f111](https://github.com/bjgreenberg/vendor-dashboard/commit/197f111e220772f29f2dc6f535fe096a4c606088))

## [2.4.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.3.1...v2.4.0) (2026-08-26)

Two new watch surfaces — Coalition (Control) via the Instatus adapter, and a US Government composite spanning Login.gov, SSA, cloud.gov, and the VA APIs — plus a resilience fix (three adapters now fail closed on empty vote sets instead of reporting green) and status-page SEO matched to outage-intent queries.


### Features

* add Coalition (Control) vendor via the Instatus adapter ([#98](https://github.com/bjgreenberg/vendor-dashboard/issues/98)) ([284974e](https://github.com/bjgreenberg/vendor-dashboard/commit/284974ed48d179cd5f2240b68d107b572c8ab786))
* add US Government composite vendor (Login.gov, SSA, cloud.gov) ([#100](https://github.com/bjgreenberg/vendor-dashboard/issues/100)) ([54041cc](https://github.com/bjgreenberg/vendor-dashboard/commit/54041cc63497a3cf7f4c546e6b5d72e3957f0efc))
* add VA APIs to the US Government composite ([#101](https://github.com/bjgreenberg/vendor-dashboard/issues/101)) ([9f445fa](https://github.com/bjgreenberg/vendor-dashboard/commit/9f445fac4459ef4656c252e150c1bc34f1694f4e))


### Bug Fixes

* fail closed on empty vote sets in three adapters ([#102](https://github.com/bjgreenberg/vendor-dashboard/issues/102)) ([97e93a8](https://github.com/bjgreenberg/vendor-dashboard/commit/97e93a80dfeed6426e943a73804aa35369bf4905))
* **seo:** status page title and description match outage-intent queries ([#103](https://github.com/bjgreenberg/vendor-dashboard/issues/103)) ([c37e556](https://github.com/bjgreenberg/vendor-dashboard/commit/c37e556fb31dded11124bd726c7584b4526358fe))

## [2.3.1](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.3.0...v2.3.1) (2026-08-13)


### Bug Fixes

* grant the fix-proposal job the tools its prompt requires ([#94](https://github.com/bjgreenberg/vendor-dashboard/issues/94)) ([bcce5c5](https://github.com/bjgreenberg/vendor-dashboard/commit/bcce5c578934012339014c8d14bc5bf301f24b39))

## [2.3.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.2.0...v2.3.0) (2026-08-13)


### Features

* add Zscaler via a Trust-portal adapter — eight production clouds, US vantage, services not PoPs ([#86](https://github.com/bjgreenberg/vendor-dashboard/issues/86)) ([ab5d331](https://github.com/bjgreenberg/vendor-dashboard/commit/ab5d33162d953bf422bec1cd057321790cd51222))
* AI fix-proposal job for endpoint-rot issues, gated on ANTHROPIC_API_KEY ([#89](https://github.com/bjgreenberg/vendor-dashboard/issues/89)) ([7a757c8](https://github.com/bjgreenberg/vendor-dashboard/commit/7a757c8a47cabba3aad6f6ad2e1f925fe9ae9132))
* declare the site's icon surface on the board; intrinsic dimensions on every img ([#76](https://github.com/bjgreenberg/vendor-dashboard/issues/76)) ([96c0ba9](https://github.com/bjgreenberg/vendor-dashboard/commit/96c0ba9ec501013b8e13f485fdba148849d7f633))
* endpoint-rot watchdog — streak tracking, deterministic diagnosis, self-filing issues ([#87](https://github.com/bjgreenberg/vendor-dashboard/issues/87)) ([048a7ea](https://github.com/bjgreenberg/vendor-dashboard/commit/048a7eacf0f2d41c7cfc4de04bccba91fb369e3d))
* theme-color meta on the board — matches the site's brand accent ([#78](https://github.com/bjgreenberg/vendor-dashboard/issues/78)) ([be44e40](https://github.com/bjgreenberg/vendor-dashboard/commit/be44e40849522f363c748c446a898cc443cdc454))


### Bug Fixes

* **deps:** bump nanoid past GHSA-2v37-7h3g-55p8 ([#85](https://github.com/bjgreenberg/vendor-dashboard/issues/85)) ([ad3d1e0](https://github.com/bjgreenberg/vendor-dashboard/commit/ad3d1e09d725a2b28fee851d71969c5f1107a753))
* grant id-token to the fix-proposal workflow — OIDC exchange requires it ([#91](https://github.com/bjgreenberg/vendor-dashboard/issues/91)) ([de24369](https://github.com/bjgreenberg/vendor-dashboard/commit/de24369656ffa30066403727043ca5656c881f35))
* repoint Anthropic to status.claude.com ([#88](https://github.com/bjgreenberg/vendor-dashboard/issues/88)) ([853b5bf](https://github.com/bjgreenberg/vendor-dashboard/commit/853b5bf724607a85a6a22f14b5f94115ce29e6c6))
* repoint SendGrid to Twilio's status page, scoped to the SendGrid components ([#84](https://github.com/bjgreenberg/vendor-dashboard/issues/84)) ([8364dd1](https://github.com/bjgreenberg/vendor-dashboard/commit/8364dd17519a290691297284af8c58c5651c2a0e))

## [2.2.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.1.0...v2.2.0) (2026-08-05)


### Features

* **analytics:** report alongside the site — CF beacon + the site's consent gate ([#70](https://github.com/bjgreenberg/vendor-dashboard/issues/70)) ([f12ff60](https://github.com/bjgreenberg/vendor-dashboard/commit/f12ff604c25977bf3988bcfd00337be41ce3afed))
* **discord:** geographies inform, US regions vote (scope.regionGroups) ([#68](https://github.com/bjgreenberg/vendor-dashboard/issues/68)) ([ac15971](https://github.com/bjgreenberg/vendor-dashboard/commit/ac15971f485e8850ce5a947300c3dab0e48c98e6))


### Bug Fixes

* **config:** fetch OutSystems from the canonical statuspage.io host — the vanity domain 418s Cloudflare Workers ([#73](https://github.com/bjgreenberg/vendor-dashboard/issues/73)) ([0394e6b](https://github.com/bjgreenberg/vendor-dashboard/commit/0394e6b15ff747684de278a5e0448dff8753f503))
* harden the two CodeQL findings — full regex escape for region tokens, fixpoint tag stripping for BetterStack labels ([#74](https://github.com/bjgreenberg/vendor-dashboard/issues/74)) ([000efe9](https://github.com/bjgreenberg/vendor-dashboard/commit/000efe93f52b493ffc9012bf63b4de618dc16ed3))
* HSTS on every /service-status response, bounded caching for static assets ([#71](https://github.com/bjgreenberg/vendor-dashboard/issues/71)) ([46e9bf0](https://github.com/bjgreenberg/vendor-dashboard/commit/46e9bf01862cda3418b0acee4ce06762f44454c2))
* **ui:** move the how-to note above the service board — it explained the rows only after you'd scrolled past all of them ([#72](https://github.com/bjgreenberg/vendor-dashboard/issues/72)) ([a655840](https://github.com/bjgreenberg/vendor-dashboard/commit/a655840ada8b5bc824db7ea18bab4191be4da845))

## [2.1.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v2.0.0...v2.1.0) (2026-08-04)


### Features

* **aws:** US vantage point — foreign-region events inform the card, not the row ([#62](https://github.com/bjgreenberg/vendor-dashboard/issues/62)) ([41ff8a0](https://github.com/bjgreenberg/vendor-dashboard/commit/41ff8a03adbb75bb3f0662f5955fe64f3bb8953a))
* **ui:** tab-return refresh — never stale when you look, never yanked while you read ([#56](https://github.com/bjgreenberg/vendor-dashboard/issues/56)) ([7cdf671](https://github.com/bjgreenberg/vendor-dashboard/commit/7cdf671d9cea244b333401bce0b9832f9dbc4169))
* US vantage point — scoped regions vote on severity, the rest informs (operator decision) ([#61](https://github.com/bjgreenberg/vendor-dashboard/issues/61)) ([ce6dcfc](https://github.com/bjgreenberg/vendor-dashboard/commit/ce6dcfc9e8f05b5b188c360bf56ed6adb37439d0))


### Bug Fixes

* monitor probes the Worker directly; pin patched undici (two GitHub failures) ([#67](https://github.com/bjgreenberg/vendor-dashboard/issues/67)) ([9f5da81](https://github.com/bjgreenberg/vendor-dashboard/commit/9f5da81fa84ab7cc7adef0cc077d532dd137b453))
* **statuspage:** group-mode components name the regions driving their status ([#59](https://github.com/bjgreenberg/vendor-dashboard/issues/59)) ([5d4df8b](https://github.com/bjgreenberg/vendor-dashboard/commit/5d4df8ba5694670bbfeef94d0ae5a7a5016e124b))
* **ui:** remove the per-row permalink glyph — twice-misread is a failed affordance ([#65](https://github.com/bjgreenberg/vendor-dashboard/issues/65)) ([40896ad](https://github.com/bjgreenberg/vendor-dashboard/commit/40896adb1bc20321935eae0d0dd35132bb0843a1))
* **ui:** the filter explains its matches instead of looking broken ([#66](https://github.com/bjgreenberg/vendor-dashboard/issues/66)) ([fa2bb48](https://github.com/bjgreenberg/vendor-dashboard/commit/fa2bb483b0ac4b582109ff7e1cd1ab7746adde22))

## [2.0.0](https://github.com/bjgreenberg/vendor-dashboard/compare/v1.1.0...v2.0.0) (2026-08-03)


### ⚠ BREAKING CHANGES

* vendor status dashboard v2.0.0 — Apps Script to Cloudflare Worker ([#17](https://github.com/bjgreenberg/vendor-dashboard/issues/17))

### Features

* 2026-08-01 production line — CPU-ceiling sharding, Microsoft composite, AWS/IBM/Oracle onboarding ([#32](https://github.com/bjgreenberg/vendor-dashboard/issues/32)) ([30626d6](https://github.com/bjgreenberg/vendor-dashboard/commit/30626d6f5c54554160f45ed42fdfdc7b29083bb6))
* add Meta and Signal; document the rest of the social set ([#20](https://github.com/bjgreenberg/vendor-dashboard/issues/20)) ([60c66a1](https://github.com/bjgreenberg/vendor-dashboard/commit/60c66a1846454eb93fd88dc3bd30a512914d40cd))
* convert the Workers Paid plan into enforced reality (closes audit H2) ([#49](https://github.com/bjgreenberg/vendor-dashboard/issues/49)) ([294799f](https://github.com/bjgreenberg/vendor-dashboard/commit/294799f27af1f4a1ba8e8a7b4f25edf8386b4008))
* **deploy:** Deploy to Cloudflare button; schema becomes D1 migrations ([#51](https://github.com/bjgreenberg/vendor-dashboard/issues/51)) ([2282211](https://github.com/bjgreenberg/vendor-dashboard/commit/22822111f2c73df01a1efa7af0b25c8ffad450a2))
* **health:** /health answers from run_meta — freshness, D1 reachability, 503 when stale (audit H3, L3) ([#40](https://github.com/bjgreenberg/vendor-dashboard/issues/40)) ([2e87ac4](https://github.com/bjgreenberg/vendor-dashboard/commit/2e87ac45d728f6bda6ea5ab85c95271c26305ad6))
* self-hosted vendor logos; reject the Adobe lighter-touch ([#22](https://github.com/bjgreenberg/vendor-dashboard/issues/22)) ([9824fbf](https://github.com/bjgreenberg/vendor-dashboard/commit/9824fbf7774b454fb3cadebff2cfaa5de336a420))
* share card, social metadata and a share bar ([#27](https://github.com/bjgreenberg/vendor-dashboard/issues/27)) ([82225e8](https://github.com/bjgreenberg/vendor-dashboard/commit/82225e8a5d359c54e077c23f56f0b9fe40127b06))
* **share:** add Facebook, Threads and Mastodon to the share bar ([#29](https://github.com/bjgreenberg/vendor-dashboard/issues/29)) ([12ccf34](https://github.com/bjgreenberg/vendor-dashboard/commit/12ccf34441573502c53c8407dd25d19a4aec78d5))
* **ui:** default this page to dark; record Docusign watch and Freshworks ([#19](https://github.com/bjgreenberg/vendor-dashboard/issues/19)) ([d19aab3](https://github.com/bjgreenberg/vendor-dashboard/commit/d19aab3670b2a95bbaad3be18e0c015e26f2c1ee))
* vendor status dashboard v2.0.0 — Apps Script to Cloudflare Worker ([#17](https://github.com/bjgreenberg/vendor-dashboard/issues/17)) ([e8eacd3](https://github.com/bjgreenberg/vendor-dashboard/commit/e8eacd3cd01440124d37bc66478f6f7d2da55827))


### Bug Fixes

* **a11y:** dark-mode status colours failed WCAG 2.2 AA ([#21](https://github.com/bjgreenberg/vendor-dashboard/issues/21)) ([6b2d00e](https://github.com/bjgreenberg/vendor-dashboard/commit/6b2d00e2862587f753e6bc85816306a00c51b8dc))
* **collect:** every fetch gets a deadline — advisory calls could hang the shard (audit M3) ([#39](https://github.com/bjgreenberg/vendor-dashboard/issues/39)) ([eb80c28](https://github.com/bjgreenberg/vendor-dashboard/commit/eb80c28274f9a11e408d9c4eb6c9465545783fac))
* **collect:** shard collection so a run cannot exceed the subrequest ceiling ([#30](https://github.com/bjgreenberg/vendor-dashboard/issues/30)) ([e1f57f7](https://github.com/bjgreenberg/vendor-dashboard/commit/e1f57f7dc5d4c4ad712c7f519c6a7af3befc42cb))
* **microsoft:** fall back to a second endpoint ([#25](https://github.com/bjgreenberg/vendor-dashboard/issues/25)) ([cd54b8d](https://github.com/bjgreenberg/vendor-dashboard/commit/cd54b8d03535ac05f059df1aa60d2c40d5bfe8cc))
* **release:** manifest claimed a release that never happened ([#26](https://github.com/bjgreenberg/vendor-dashboard/issues/26)) ([29b8430](https://github.com/bjgreenberg/vendor-dashboard/commit/29b8430bc0ac2e23883fd184faa8904ea031eedd))
* render-diagrams gate runs on stock macOS bash 3.2 ([#9](https://github.com/bjgreenberg/vendor-dashboard/issues/9)) ([8881a98](https://github.com/bjgreenberg/vendor-dashboard/commit/8881a98e53880bdf86bda71427dcfbd24a3c34eb))
* **shard:** derive rotation from the epoch so it survives midnight at any count ([#31](https://github.com/bjgreenberg/vendor-dashboard/issues/31)) ([09e5479](https://github.com/bjgreenberg/vendor-dashboard/commit/09e547908ccba0b36c8e511e2037b9d165f415d1))
* **storage:** bound history growth — 90-day retention in the write batch (audit L4) ([#43](https://github.com/bjgreenberg/vendor-dashboard/issues/43)) ([85ec92a](https://github.com/bjgreenberg/vendor-dashboard/commit/85ec92a4b4e49eead113e1a820051474fafcc1c6))
* **ui:** logos on both themes, equal size, right of the name; widen intro ([#23](https://github.com/bjgreenberg/vendor-dashboard/issues/23)) ([5e6f978](https://github.com/bjgreenberg/vendor-dashboard/commit/5e6f978005e0ce7719d721fc47c47f468ae23e30))
* **ui:** marks lead the row and fill their chip ([#24](https://github.com/bjgreenberg/vendor-dashboard/issues/24)) ([d878e99](https://github.com/bjgreenberg/vendor-dashboard/commit/d878e998a12c5884f3280bb67325b46c98b9eb71))

## [2.0.0] - 2026-07-31

Complete rewrite from a single-file Google Apps Script to a Cloudflare Worker.

The rewrite was driven by an extraction audit
([`docs/audit/2026-07-30-extraction-audit.md`](docs/audit/2026-07-30-extraction-audit.md))
which found **four independent sources of false green** — vendors reporting
"Operational" regardless of reality — with a single common cause: no test ever
asserted an adapter's output against a recorded payload.

### Added

- **Runtime-agnostic engine** (`src/engine/`) with `fetchFn` and `now()`
  injected, so every adapter is testable without a network or a Worker runtime.
- **Ordered severity model** — `major_outage > partial_outage > degraded >
  unknown > maintenance > operational` — replacing a binary
  Operational/Degraded that discarded the gradations vendors already publish.
  `unknown` deliberately outranks `operational`.
- **Component scoping** by group or exact name, with drift warnings when a
  configured name matches nothing live.
- **Roll-up with progressive disclosure** — healthy vendors collapse to one row;
  unhealthy ones break out only the affected children. Zoom publishes 283
  components.
- **Ten adapters**: Statuspage, Instatus, Google, Apple, Okta (Atom),
  Salesforce, Concur, SorryApp, Better Stack, Microsoft — each pinned against a
  recorded payload.
- **Bounded retry** with a run-wide budget, sized against the Workers free-plan
  50-subrequest ceiling.
- **D1 persistence** — snapshot replaced transactionally in one batch, plus an
  append-only history table.
- **Dashboard** with client-side search, severity-ordered rows, a persisted
  three-state System/Light/Dark control, skip link, and accessible markup.
- **Staleness banner** — the dead-man's switch for the collector itself.
- **146 tests**, all written red-first.

### Fixed

- **H1 — Microsoft was hardcoded green.** The adapter fetched the endpoint,
  discarded the result, and returned a literal `"Operational"` row; Microsoft
  had displayed healthy 100% of the time since the tool was written. Now parses
  the payload, and is labelled **"Microsoft (Consumer Services)"** because that
  endpoint omits Exchange, SharePoint, Entra, Intune and Defender.
- **H2 — the malformed-row guard caused the crash it existed to prevent.**
  `const rows` was reassigned, throwing a `TypeError` precisely when an adapter
  returned a bad row, so nothing was written and stale data persisted silently.
- **H3 — component scoping was inert.** Measured live in both directions:
  Cloudflare under-reported (46 non-operational components, almost all routine
  edge re-routing), KnowBe4 over-reported (an incident about their online store
  while the vendor's own indicator read `none`).
- **H4 — error handling failed open.** A network failure returned a row whose
  status column read `Operational`. All failure paths now yield `unknown`.
- **H6 — Stormboard was permanently green.** The vendor migrated to Better
  Stack; the fallback tested `/\boperational\b/` against the whole document — a
  word appearing 7 times in that markup regardless of status. Now parses the
  structural status marker and fails closed.
- **H7 — Concur was permanently green.** The status page became a client-side
  app serving an empty shell; the scraped strings appeared zero times, and the
  sanity guard passed because "Concur" sits in the shell's `<title>`. Now uses
  the JSON API the app itself calls.
- **M1** — severity gradations preserved, making severity-ordered sorting
  possible at all.
- **M2** — component-level outages are detected; the page indicator is read.
- **M3** — the snapshot write is transactional; a mid-write failure can no
  longer leave an empty board.
- **M4** — all vendor-supplied content is escaped on output, behind a strict CSP
  with a per-response nonce.
- **M5** — vendors are fetched concurrently with per-request deadlines.
- **L1–L4** — dead code removed, honest User-Agent, full header validation,
  config-drift detection.
- **An empty board no longer renders as "All systems operational."** Caught on
  the first live deploy: zero records means nothing was checked.

### Changed

- Deployment is `wrangler deploy`; the Apps Script `clasp push` flow is gone.
- Vendor configuration moved out of source entirely into
  `config/vendors.example.json`.
- CI gates on real unit tests and a build check rather than syntax validity.
- Served at `/service-status` rather than `/status`, which conventionally means
  "the status of this site".

### Removed

- **StatusGator**, a third-party aggregator, and with it Freshdesk, Freshservice
  and Paylocity — none publishes a public machine-readable status endpoint. A
  monitored row with no real data source reports health it never verified.
- `Code.js`, `appsscript.json`, `jsconfig.json` — the Apps Script
  implementation, fully superseded.

### Security

- Vendor incident text is treated as untrusted third-party input and escaped at
  the render boundary; strict CSP (`default-src 'none'`) with a per-response
  nonce.
- Only the canonical host is indexable; the `workers.dev` address serves
  `noindex` so it cannot compete as a duplicate.
- No credential has ever entered this repository's history — `.clasp.json` and
  `creds.json` are gitignored and were verified never committed.
