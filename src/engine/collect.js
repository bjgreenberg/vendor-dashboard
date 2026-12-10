/**
 * Collection orchestrator.
 *
 * Runtime-agnostic by construction: the caller injects `fetchFn` and `now`, so
 * this same module runs under a Cloudflare Worker, plain Node, a GCP Cloud Run
 * service, or a test with zero network. That injection is what keeps a future
 * non-Cloudflare deployment possible without touching the engine.
 *
 * Preserves the one property the predecessor genuinely got right: every vendor
 * is isolated, so one vendor's outage or payload change degrades exactly one
 * row and never the run. It corrects what the predecessor got wrong: a failed
 * check now reports UNKNOWN rather than a green row (audit finding H4), and
 * vendors are fetched concurrently with a deadline rather than serially with
 * none (finding M5).
 */

import { SEVERITY, compareRecords, rank, worst as worstOf } from './severity.js';
import { unknownRecord, makeRecord } from './record.js';
import { parseStatuspage } from './adapters/statuspage.js';
import { parseInstatus } from './adapters/instatus.js';
import { parseGoogle } from './adapters/google.js';
import { parseApple } from './adapters/apple.js';
import { parseOktaAtom } from './adapters/okta.js';
import { parseSalesforce } from './adapters/salesforce.js';
import { parseConcur } from './adapters/concur.js';
import { parseConcurStatus, isReadableConcurDoc } from './adapters/concur-status.js';
import { parseSorryApp } from './adapters/sorryapp.js';
import { parseBetterStack, parseBetterStackSections } from './adapters/betterstack.js';
import { parseMicrosoft, parseMicrosoftFeed, parseMicrosoftConsumer, parseMicrosoftAdminPost } from './adapters/microsoft.js';
import { parseAzureFeed, parseAzureDevOps, parseAzurePost } from './adapters/azure.js';
import { parseAws } from './adapters/aws.js';
import { parseIbmCloud } from './adapters/ibm.js';
import { parseOracle } from './adapters/oracle.js';
import { parseMetaStatus } from './adapters/metastatus.js';
import { parseSignal } from './adapters/signal.js';
import { parseZscaler, isReadableZscalerCloud } from './adapters/zscaler.js';
import { parseDocusign } from './adapters/docusign.js';
import { addPageComponents, incidentIoComponents, isReadableIncidentIo } from './adapters/incidentio.js';

/** Deadline for every try at a URL but the last. A hung status page must not stall the run. */
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * How much longer the LAST try at a URL waits: 2.5x, so 10 s, 10 s, 25 s.
 *
 * A status feed sometimes accepts the request and then sends nothing. One
 * stall was measured on 2026-10-01 against Atlassian Statuspage: 0 bytes for
 * 15 s, then 0.07 s on the next request. In production all three 10 s tries
 * aborted, and the vendor read `unknown` for a 15-minute cycle (250 of 283
 * unknown checks in 14 days were Statuspage vendors).
 *
 * WHY all three tries failed is NOT established. Either a stall outlasts the
 * ~31 s the three tries span, or each request waits on a slow origin of its
 * own and 10 s is never enough. A patient last try covers both, up to about
 * 46 s from the first request, without sending anything extra. `retried` in
 * the run result (attempt and elapsed ms per recovered fetch) is how the
 * number gets checked against production.
 *
 * A multiple of `timeoutMs`, not a second absolute number, so `timeoutMs`
 * stays the one knob that bounds a fetch: a caller who sets 2 s gets 2, 2, 5.
 *
 * It costs wall time only (a scheduled Worker may run 15 minutes; waiting on
 * a fetch uses no CPU). A dead single-document vendor now holds its shard's
 * write for ~46 s instead of ~31 s. That is inside the one-minute cron; a
 * vendor with a fallback URL or many secondary documents (Zscaler, Concur)
 * could already run past a minute and now runs 15 s longer per URL.
 */
const LAST_ATTEMPT_PATIENCE = 2.5;

/** Base backoff between retries; multiplied by attempt number and jittered. */
const DEFAULT_RETRY_DELAY_MS = 250;

/**
 * Total retries allowed across ALL vendors in one run.
 *
 * This bounds RETRIES only. It is not, and never was, a bound on the run's
 * total subrequests — see DEFAULT_SUBREQUEST_BUDGET, which is.
 *
 * 20, raised from 10 on 2026-10-01. The largest shards hold seven and eight
 * feeds, and Statuspage stalls are correlated: with 10, the second tries of
 * eight stalled feeds used the whole budget and six of them never reached
 * the patient third try. 20 gives every feed in the largest shard both
 * retries (8 + 16 = 24 requests), still under the subrequest budget of 40.
 */
const DEFAULT_RETRY_BUDGET = 20;

/**
 * Sanity ceiling on subrequests for one collect() call. (A Worker invocation
 * may make more than one: its batch, then re-looks at vendors that failed.)
 *
 * ORIGIN: the Workers free plan killed an invocation at 50 external
 * subrequests, so this budget existed to convert a fatal, silent, whole-run
 * failure into a bounded and LOUD one. Workers Paid (2026-08-02) raised the
 * plan ceiling to 1,000, so the hard kill is gone — but the budget stays:
 * a sharded run costs ~5, so anything approaching 40 means a retry storm or
 * a config mistake, and bounding it keeps the failure mode loud instead of
 * letting a bug burn quota invisibly. Redirect chains still count against
 * the plan ceiling without being visible as fetch calls here.
 */
export const DEFAULT_SUBREQUEST_BUDGET = 40;

/**
 * The config keys that name a document beyond a vendor's first one.
 * `collectOne` fetches each of them through `readExtra`, except an entry
 * that IS the vendor's `url` (Concur's first data centre, Zscaler's first
 * cloud): that document is already in hand and is reused.
 */
const EXTRA_DOCUMENT_KEYS = ['componentsUrl', 'incidentsUrl', 'statusUrls', 'clouds', 'bannerUrl'];

/**
 * Is this vendor configured to read more than one document?
 *
 * A cheap answer from config, for callers that want to skip such a vendor
 * before spending requests on it. It is NOT the safety check: a key this list
 * has not heard of would slip past it. The authoritative answer is
 * `usedExtraDocuments` in a collect() result, which is set by the code that
 * actually fetched the document.
 *
 * Checked on the vendor and on each source of a composite.
 *
 * @param {object} vendor a config entry
 * @returns {boolean}
 */
export function hasExtraDocuments(vendor) {
  const one = (v) => EXTRA_DOCUMENT_KEYS.some((key) => v?.[key] != null);
  return one(vendor) || (Array.isArray(vendor?.sources) && vendor.sources.some(one));
}

/**
 * The note a card carries when part of a vendor could not be read
 * (worklist #132, decided 2026-10-02: the row keeps the status that WAS
 * verified, and says what is missing).
 *
 * Written for a reader, not an operator: the dashboard shows a record's first
 * warning on the card as it stands.
 *
 * @param {{noun: string, total: number, unread: string[]} | null} units the
 *   vendor's data centres or clouds, when it has them
 * @param {string[]} singles other documents that could not be read, each as a
 *   noun phrase ("the component list")
 * @returns {string} '' when nothing is missing
 */
function partialNote(units, singles) {
  const sentences = [];
  if (units && units.unread.length > 0) {
    const k = units.unread.length;
    const shown = units.unread.slice(0, 4).join(', ');
    const more = k > 4 ? ` and ${k - 4} more` : '';
    sentences.push(
      `${k} of ${units.total} ${units.noun}s could not be read (${shown}${more}). The status shown is from the other ${units.total - k}.`,
    );
  }
  for (const what of singles) {
    sentences.push(`${what.charAt(0).toUpperCase()}${what.slice(1)} could not be read. The status shown does not include it.`);
  }
  return sentences.join(' ');
}

/**
 * A data centre's name, from a Concur status_history URL.
 * @param {string} url
 * @param {number} index position in `statusUrls`, the fallback name
 */
function dataCenterOf(url, index) {
  try {
    const dc = new URL(url).searchParams.get('data_center');
    if (dc) return dc.toUpperCase();
  } catch {
    /* not a URL: fall through to the position */
  }
  return `#${index + 1}`;
}

/** Marker so an exhausted budget is reported distinctly from a vendor outage. */
export const BUDGET_EXHAUSTED = 'subrequest budget exhausted';

/**
 * Identify ourselves honestly.
 *
 * Audit finding L2: the predecessor forged a Chrome 91 user agent from 2021.
 * A stale forged UA is *more* likely to be filtered by bot protection than an
 * honest one, and vendors generally welcome well-behaved status pollers.
 */
export const USER_AGENT = 'vendor-dashboard/2.0 (+https://briangreenberg.net/service-status; status monitor)';

/**
 * Adapters that consume parsed JSON.
 * @type {Record<string, (payload: any, opts: any) => any>}
 */
const JSON_ADAPTERS = {
  statuspage: parseStatuspage,
  instatus: parseInstatus,
  google: parseGoogle,
  apple: parseApple,
  salesforce: parseSalesforce,
  concur: parseConcur,
  'concur-status': parseConcurStatus,
  sorryapp: parseSorryApp,
  microsoft: parseMicrosoft,
  'azure-devops': parseAzureDevOps,
  'azure-post': parseAzurePost,
  'microsoft-consumer': parseMicrosoftConsumer,
  'microsoft-admin': parseMicrosoftAdminPost,
  aws: parseAws,
  oracle: parseOracle,
  metastatus: parseMetaStatus,
  zscaler: parseZscaler,
  docusign: parseDocusign,
};

/**
 * Adapters that consume raw text.
 * @type {Record<string, (text: string, opts: any) => any>}
 */
const TEXT_ADAPTERS = {
  okta: parseOktaAtom,
  'microsoft-feed': parseMicrosoftFeed,
  'azure-feed': parseAzureFeed,
  'ibm-cloud': parseIbmCloud,
  signal: parseSignal,
  betterstack: parseBetterStack,
};

/**
 * HTTP statuses worth a second look.
 *
 * 404 is NOT retryable, despite once being listed here.
 *
 * It was added because Microsoft's endpoint measured ~50% availability on
 * 2026-07-31 — the same URL returning 200, then 404, then 404 within seconds.
 * That reading was real but the diagnosis was wrong: the route was being
 * PROGRESSIVELY DECOMMISSIONED, not flapping. By 2026-08-01 it answered 404
 * every time with `{"Message":"No HTTP resource was found ..."}`, and so did
 * the admin.microsoft.com sibling configured as its fallback.
 *
 * Retrying a retired route cannot succeed. It spends up to three subrequests
 * per vendor from a budget capped at 50 to arrive at the same `unknown` — and
 * on the free plan that spend is exactly what starved other vendors. A 404 is
 * a statement that the resource does not exist; the correct response is to fix
 * the URL, which is what was done (see adapters/microsoft.js).
 */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Is this status worth ANOTHER LOOK a minute later (see `waitable` in
 * collect())?
 *
 * Any 5xx (500 to 599), a 408 or a 425: the far end, or something in front of
 * it, having a bad moment, and a minute is often enough. That is wider than
 * RETRYABLE_STATUS on purpose (a CDN's 520 to 524 are not retried at once,
 * but they do pass). Not a 429: that is the far end asking us to slow down,
 * and coming back a minute later with three more tries is not slowing down.
 * Not a code above 599 either: those are not HTTP (999 is a common bot
 * block), and a host that refused us on purpose is the 429 case again.
 *
 * @param {number} status
 */
const isWaitableStatus = (status) => (status >= 500 && status <= 599) || status === 408 || status === 425;

/** Attempts per vendor, including the first. */
const MAX_ATTEMPTS = 3;

/**
 * Fetch with bounded retry.
 *
 * Retries consume a budget SHARED across the whole run, not just per vendor.
 * On the Workers free plan the subrequest ceiling is 50 per invocation; 34
 * vendors each retrying twice would be 102 and the run would be killed
 * mid-flight. The shared budget makes the worst case arithmetic rather than
 * hopeful.
 *
 * Callers may pass several URLs. Each is tried in turn with the full retry
 * policy before moving on, which matters when a vendor publishes the same feed
 * at more than one address with PARTLY INDEPENDENT availability. Microsoft is
 * the case in point: measured over six rounds, portal.office.com and
 * admin.microsoft.com each failed roughly half the time, but both failed
 * together only twice — so falling back converts a coin flip into a good bet.
 *
 * @param {string[]} urls primary first, then fallbacks
 * @param {object} ctx
 * @returns {Promise<{ok: true, body: string} | {ok: false, reason: string, waitable: boolean}>}
 */
async function fetchWithFallback(urls, ctx) {
  let lastReason = 'fetch failed';
  // True if ANY url failed waitably, not only the last one tried: a stalled
  // primary behind a fallback that answers 404 is still a stall.
  let waitable = false;
  for (const url of urls) {
    const attempt = await fetchWithRetry(url, ctx);
    if (attempt.ok) return attempt;
    lastReason = attempt.reason;
    waitable = waitable || attempt.waitable;
    // Only spend a fallback if the budget still allows it.
    if (ctx.budget.remaining <= 0) break;
  }
  return { ok: false, reason: lastReason, waitable };
}

/**
 * Decode a response body, honouring UTF-16.
 *
 * `response.text()` ALWAYS decodes as UTF-8 per the fetch spec, regardless of
 * the charset the server declared. AWS serves
 * health.aws.amazon.com/public/currentevents as
 * `application/json;charset=utf-16` with a BOM, so text() would return
 * mojibake and every parse would fail closed to `unknown` -- a vendor that
 * looks broken when it is merely unusual.
 *
 * Sniffs the BOM rather than trusting the header, because the bytes are the
 * ground truth and a mislabelled charset is commoner than a wrong BOM. Falls
 * back to UTF-8, which is what every other vendor here uses.
 *
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function decodeBody(response) {
  const declared = String(response.headers?.get?.('content-type') ?? '').toLowerCase();
  if (!declared.includes('utf-16')) return response.text();

  const buf = new Uint8Array(await response.arrayBuffer());
  const encoding =
    buf[0] === 0xff && buf[1] === 0xfe
      ? 'utf-16le'
      : buf[0] === 0xfe && buf[1] === 0xff
        ? 'utf-16be'
        : 'utf-16le'; // declared utf-16 with no BOM: little-endian is the common case
  return new TextDecoder(encoding).decode(buf);
}

/**
 * @param {string} url
 * @param {object} ctx
 * @returns {Promise<{ok: true, body: string} | {ok: false, reason: string, waitable: boolean}>}
 *   `waitable`: the LAST try failed in a way that asking again a minute later
 *   could fix — no answer at all (a network error or a deadline), or a status
 *   that isWaitableStatus accepts. Decided here, from the failure itself, so nothing
 *   downstream has to read the reason text to find out. Our own exhausted
 *   subrequest budget is worded as a failed fetch but is not the vendor's
 *   doing, and is never waitable.
 */
async function fetchWithRetry(url, ctx) {
  const { fetchFn, now, timeoutMs, lastAttemptTimeoutMs, retryDelayMs, budget, retried } = ctx;
  let lastReason = 'fetch failed';
  let waitable = false;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (attempt > 1) {
      // Budget is shared and mutable; when it runs out, stop retrying.
      if (budget.remaining <= 0) break;
      budget.remaining -= 1;
      if (retryDelayMs > 0) {
        // Backoff with jitter so a flaky vendor is not hammered in lockstep.
        const wait = retryDelayMs * attempt * (0.5 + Math.random());
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }

    try {
      // AbortSignal.timeout exists in Workers and modern Node. Guard anyway so
      // an environment lacking it degrades to "no deadline" rather than crashing.
      // The last try waits longer (see LAST_ATTEMPT_PATIENCE).
      const deadlineMs = attempt === MAX_ATTEMPTS ? lastAttemptTimeoutMs : timeoutMs;
      const startedAt = now().getTime();
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(deadlineMs)
          : undefined;

      const response = await fetchFn(url, {
        signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/xml, text/html' },
      });

      if (response && response.ok === false) {
        lastReason = `fetch returned HTTP ${response.status}`;
        waitable = isWaitableStatus(response.status);
        if (RETRYABLE_STATUS.has(response.status)) continue;
        return { ok: false, reason: lastReason, waitable };
      }

      const body = await decodeBody(response);
      // Record a fetch that needed a retry: which try answered and how long
      // that try took. A vendor that recovers this way leaves no other trace
      // (its row is green, the failed tries' reasons are gone), and
      // `attempt: 3` with a long `ms` is the only evidence of how long real
      // stalls last. The url is ours, from config; nothing of the vendor's
      // payload is recorded.
      if (attempt > 1) retried.push({ url, attempt, ms: now().getTime() - startedAt });
      return { ok: true, body };
    } catch (error) {
      // A network-level failure is transient by nature; retry it.
      lastReason = `fetch failed: ${error?.message ?? String(error)}`;
      waitable = error?.message !== BUDGET_EXHAUSTED;
    }
  }

  return { ok: false, reason: lastReason, waitable };
}

/**
 * Fetch and parse a single vendor. Never throws — every failure path returns an
 * UNKNOWN record so the caller always gets one row per configured vendor.
 *
 * @param {object} vendor config entry
 * @param {object} ctx
 * @returns {Promise<import('./record.js').StatusRecord>}
 */
/**
 * Collect a vendor whose status comes from SEVERAL endpoints, merged into one
 * row.
 *
 * Microsoft is the motivating case. It publishes four unrelated feeds --
 * consumer products, Azure, the M365 admin centre, the Power Platform admin
 * centre -- plus Azure DevOps on a separate host. As five sibling rows they
 * sorted apart alphabetically and read as five unrelated companies. As one row
 * with grouped components, a reader sees "Microsoft" and expands to find which
 * part is affected, which is the same progressive disclosure every other
 * multi-component vendor already uses.
 *
 * Merge rules, all of which follow from the governing rule:
 *   - Row severity is the WORST across sources. One healthy source cannot mask
 *     a broken sibling.
 *   - A source that fails contributes an `unknown` component and its reason,
 *     rather than being silently dropped. Dropping it would let the row read
 *     green while a quarter of it was never checked -- the starvation bug
 *     again, at vendor scope.
 *   - Components are prefixed with their group so an expanded list is
 *     readable; a source with no components of its own becomes a single
 *     component named for its group.
 *
 * Subrequest cost is unchanged: five sources cost the same five fetches these
 * did as five separate vendors.
 *
 * @param {object} vendor
 * @param {object} ctx
 */
async function collectComposite(vendor, ctx) {
  const { now } = ctx;
  const name = vendor?.name ?? 'unknown';
  const sources = Array.isArray(vendor.sources) ? vendor.sources : [];

  if (sources.length === 0) {
    return unknownRecord(name, 'composite vendor declared no sources', {
      now,
      sourceUrl: vendor?.pageUrl,
    });
  }

  const parts = await Promise.all(
    sources.map((s) =>
      collectOne({ ...s, name }, ctx).then(
        (r) => ({ source: s, record: r }),
        (e) => ({
          source: s,
          record: unknownRecord(name, `collector error: ${e}`, { now }),
        }),
      ),
    ),
  );

  // One unverified source makes the whole vendor incomplete, whatever the
  // row's severity turns out to be: "degraded" from three sources and nothing
  // from the fourth is not a full reading.
  if (parts.some(({ record }) => record.severity === SEVERITY.UNKNOWN)) ctx.incomplete.add(name);

  const components = [];
  const warnings = [];
  const affected = [];

  for (const { source, record } of parts) {
    const group = source.group ?? record.service ?? 'Status';
    const own = Array.isArray(record.components) ? record.components : [];

    if (own.length > 0) {
      for (const c of own) {
        components.push({ ...c, name: `${group} · ${c.name}` });
      }
    } else {
      // A single-status source (e.g. "Azure: Available") has no components of
      // its own; represent it as one, so it is visible when expanded.
      components.push({
        name: group,
        severity: record.severity,
        description: record.description ?? '',
      });
    }

    for (const w of record.warnings ?? []) warnings.push(`${group}: ${w}`);
    if (rank(record.severity) > rank(SEVERITY.OPERATIONAL)) affected.push(group);
  }

  // Worst of every source's OWN verdict, and nothing else. The displayed
  // components never vote: they diverge from the verdict when a source
  // displays at group level while scoped leaves vote (VA APIs), in BOTH
  // directions. A group's rolled-up status can read healthy while a scoped
  // production leaf is down (#101, 2026-08-15), and it reads degraded when
  // only its sandbox leaf is (worklist #203, 2026-10-14: the row said Degraded
  // beside "All 53 ... report healthy"). Each source's verdict already
  // applies its scope, region lens and page indicator, exactly as it would
  // for a vendor on its own row; the display list is card detail.
  const severity = worstOf(parts.map(({ record }) => record.severity));

  return makeRecord({
    vendor: name,
    service: vendor.service ?? name,
    severity,
    // The headline agrees with the badge: a row in maintenance read "Service
    // issue" (US Government, cloud.gov's CAPI brownout, 2026-12-10).
    incidentName: !affected.length ? '' : severity === SEVERITY.MAINTENANCE ? 'Scheduled maintenance' : 'Service issue',
    description: affected.length
      ? `Affected: ${[...new Set(affected)].join(', ')}.`
      : `All ${components.length} monitored ${name} services report healthy.`,
    sourceUrl: vendor?.pageUrl ?? '',
    components,
    warnings,
    now,
  });
}

async function collectOne(vendor, ctx) {
  const { fetchFn, now } = ctx;
  const name = vendor?.name ?? 'unknown';
  const opts = {
    vendor: name,
    scope: vendor?.scope,
    componentLevel: vendor?.componentLevel,
    serviceCatalog: vendor?.serviceCatalog,
    dataCenters: vendor?.dataCenters,
    sourceUrl: vendor?.pageUrl ?? vendor?.url,
    now,
  };

  const isJson = Object.hasOwn(JSON_ADAPTERS, vendor?.type);
  const isText = Object.hasOwn(TEXT_ADAPTERS, vendor?.type);
  if (!isJson && !isText) {
    return unknownRecord(name, `no adapter registered for type "${vendor?.type}"`, opts);
  }

  const urls = [vendor.url, ...(Array.isArray(vendor.fallbackUrls) ? vendor.fallbackUrls : [])];
  const attempt = await fetchWithFallback(urls, ctx);
  if (!attempt.ok) {
    // A composite's sources carry the vendor's name, so one waitable source
    // marks the whole vendor.
    if (attempt.waitable) ctx.waitable.add(name);
    return unknownRecord(name, attempt.reason, opts);
  }
  const body = attempt.body;

  // EXTRA DOCUMENTS. Some vendors need more than the first one: a component
  // list, a catalogue, one document per data centre or per cloud. A missing
  // one must not sink the vendor (the first document still stands), so every
  // failure here returns `undefined` rather than throwing. But it is recorded
  // twice over: in `incomplete` (the vendor was NOT read in full), and, for a
  // document that decides or could change the status, on the card, as a note
  // saying what is missing (worklist #132). Before this helper each call site
  // swallowed its own failure silently, and Concur read plain green with
  // three of four data centres unread.
  //
  // "Failed" is any of: the fetch threw, the status was not ok (a 503 with a
  // JSON body used to be parsed as if it were the document), the body did not
  // parse, or `usable` says the document holds nothing to read. `usable` is
  // REQUIRED and has no default: a document that answers 200 and is empty is
  // the failure nobody notices, so every call site must say what a reading
  // looks like. A call that forgets it is treated as unread.
  //
  // `part` is how a reader would name the document: `{ what: 'the component
  // list' }`, or `{ unit: 'EU2' }` for one of a vendor's data centres or
  // clouds. `null` means the document only supplies names and cannot change
  // the status (Google's product list), so its absence earns no note.
  const unreadUnits = [];
  const unreadSingles = [];
  let units = null; // { noun, total } once a vendor is known to have them
  const markUnread = (part) => {
    ctx.incomplete.add(name);
    if (part?.unit) unreadUnits.push(part.unit);
    else if (part?.what) unreadSingles.push(part.what);
  };
  const readExtra = async (url, part, usable, parse = JSON.parse) => {
    // Recorded on every call, whether or not it succeeds: see
    // `usedExtraDocuments` in collect()'s result.
    ctx.usedExtra.add(name);
    try {
      const res = await fetchFn(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      });
      if (res?.ok === false) throw new Error(`HTTP ${res.status}`);
      const doc = parse(await res.text());
      if (!usable(doc)) throw new Error('document had nothing usable');
      return doc;
    } catch {
      markUnread(part);
      return undefined;
    }
  };
  // The adapter's record, with the note about missing parts put first. An
  // unknown row keeps its own reason: there is no status for a note to qualify.
  const finish = (record) => {
    const note = partialNote(units && { ...units, unread: unreadUnits }, unreadSingles);
    return note && record.severity !== SEVERITY.UNKNOWN
      ? { ...record, warnings: [note, ...(record.warnings ?? [])] }
      : record;
  };

  try {
    if (isText) {
      // BetterStack renders its resource list from a separate /sections
      // fragment; the main page carries no resource names at all.
      if (vendor.type === 'betterstack' && vendor.componentsUrl) {
        // If it fails, the page-level state still stands. A fragment that
        // lists no service at all is not a reading.
        const sections = await readExtra(
          vendor.componentsUrl,
          { what: 'the list of monitored services' },
          (text) => parseBetterStackSections(text).length > 0,
          (text) => text,
        );
        if (sections !== undefined) opts.sections = sections;
      }
      return finish(TEXT_ADAPTERS[vendor.type](body, opts));
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      return unknownRecord(name, 'response was not valid JSON', opts);
    }

    // Instatus splits page state and components across two endpoints; merge
    // them when a componentsUrl is configured. Advisory, like Concur's banner:
    // if it fails, the page-level status still stands.
    // Google publishes its product catalogue separately from its incidents feed.
    if (vendor.type === 'google' && vendor.componentsUrl) {
      // The catalogue is advisory; incidents still decide severity. It only
      // supplies names, so a missing one earns no note on the card.
      const products = await readExtra(
        vendor.componentsUrl,
        null,
        (doc) => Array.isArray(doc?.products) && doc.products.length > 0,
      );
      if (products !== undefined) opts.products = products;
    }

    // Docusign's health page splits the product tree (vendor.url) from the
    // incident list. The incidents document is advisory: an active incident
    // votes and supplies the card text, but if the fetch fails the components
    // still decide and the parser records a warning (opts.incidents undefined).
    if (vendor.type === 'docusign' && vendor.incidentsUrl) {
      // If it fails, parseDocusign warns and judges on components alone. An
      // empty list is a reading (no incidents); a document with no list is
      // not. A list with a bad entry in it IS read: the parser fails that
      // entry closed and keeps the rest. Refusing the whole list here would
      // throw away an active incident standing next to the bad one.
      const incidents = await readExtra(
        vendor.incidentsUrl,
        { what: 'the incident list' },
        (doc) => Array.isArray(doc?.incidents),
      );
      if (incidents !== undefined) opts.incidents = incidents;
    }

    // An incident.io page's Statuspage-compatible summary.json can leave components out (OpenAI, 2026-11-25:
    // 25 of 37, the whole Codex group missing, so the card said "all healthy" under a Degraded badge). The
    // page's own JSON (/proxy/<host>) lists every group and which component is affected. Its components are
    // ADDED to the summary's, never instead of them: a component only the summary lists still votes, and the
    // page indicator still votes, so the row cannot read greener than before. If it fails, the summary alone
    // decides, and the card says the list was read in part.
    let extraWarnings = [];
    if (vendor.type === 'statuspage' && vendor.componentsUrl && payload && typeof payload === 'object') {
      const page = await readExtra(vendor.componentsUrl, { what: 'the full component list' }, isReadableIncidentIo);
      if (page !== undefined) {
        const { components, warnings } = incidentIoComponents(page);
        payload.components = addPageComponents(payload.components, components);
        extraWarnings = warnings;
      }
    }

    if (vendor.type === 'instatus' && vendor.componentsUrl) {
      // If it fails, page.status still decides, on its own. A list with no
      // components the parser would count (it skips group headers) is not a
      // reading.
      const extra = await readExtra(
        vendor.componentsUrl,
        { what: 'the component list' },
        (doc) => Array.isArray(doc?.components) && doc.components.some((c) => c && !c.isParent),
      );
      if (extra !== undefined) payload.components = extra.components;
    }

    // SorryApp splits its component list onto a second endpoint, advertised in
    // the page payload as `links.components.href`. Without it the row has a
    // page-level status and NOTHING underneath, so a reader cannot see what the
    // vendor even covers -- the same gap found on Oracle, IBM and Seismic.
    if (vendor.type === 'sorryapp' && vendor.componentsUrl) {
      // If it fails, the page state still decides, on its own. An empty list
      // is not a reading. A list with odd entries is read: the parser keeps
      // every entry (a nameless one under a stand-in name) so none is lost.
      const listOf = (doc) => (Array.isArray(doc) ? doc : doc?.components);
      const extra = await readExtra(
        vendor.componentsUrl,
        { what: 'the component list' },
        (doc) => Array.isArray(listOf(doc)) && listOf(doc).length > 0,
      );
      if (extra !== undefined) payload.components = listOf(extra);
    }

    // concur-status reads one document PER DATA CENTRE and merges them.
    // Reading only us2 would report Concur healthy while EU customers were
    // down; the four together are still 38x cheaper than the 23.3 MB incidents
    // feed they replace. The first data centre IS vendor.url: its document
    // (already fetched, with retries) is reused, as for Zscaler below. Fetching
    // it again, once and with no retry, could lose a document already in hand,
    // and the row was then judged without the US data centre. A fallback is
    // the same feed at another address (fetchWithFallback), so a document
    // that came from one is still this data centre's; no configured vendor
    // of this type has a fallback, and a config test keeps it that way.
    //
    // A data centre that could not be read does not sink the others, and is
    // not dropped in silence either: it is named to the adapter (which shows
    // it as an unknown component, and counts it as an unknown vote when it
    // is one the config requires) and on the card.
    if (vendor.type === 'concur-status' && Array.isArray(vendor.statusUrls)) {
      units = { noun: 'data center', total: vendor.statusUrls.length };
      const docs = [];
      for (const [i, u] of vendor.statusUrls.entries()) {
        const part = { unit: dataCenterOf(u, i) };
        if (u === vendor.url) {
          // Already in hand. It answered; whether it holds a reading is the
          // same question every other data centre is asked.
          if (isReadableConcurDoc(payload)) docs.push(payload);
          else markUnread(part);
          continue;
        }
        const doc = await readExtra(u, part, isReadableConcurDoc);
        if (doc !== undefined) docs.push(doc);
      }
      payload = docs;
      opts.unreadDataCenters = [...unreadUnits];
    }

    // Concur's banner is its own "something is wrong" flag, and the adapter
    // treats a displayed one as a floor. Until 2026-10-02 it was fetched only
    // for the retired `concur` type, so for the configured vendor the floor
    // never fired.
    if (vendor.type === 'concur-status' && vendor.bannerUrl) {
      const banner = await readExtra(vendor.bannerUrl, { what: 'the issue banner' }, (doc) =>
        typeof doc?.data?.display === 'boolean',
      );
      if (banner !== undefined) opts.banner = banner;
    }

    // Zscaler publishes one document PER CLOUD, and the document does not name
    // its own cloud, so config pairs each URL with a display label. The first
    // configured cloud IS vendor.url — its document (already fetched, with
    // retries) is reused rather than fetched twice. The remaining clouds are
    // fetched once each; a missing cloud must not sink the others, so a
    // failure is recorded as a null document for the parser to report as
    // unknown-with-warning.
    if (vendor.type === 'zscaler' && Array.isArray(vendor.clouds)) {
      units = { noun: 'cloud', total: vendor.clouds.length };
      const docs = [];
      for (const cloud of vendor.clouds) {
        const part = { unit: typeof cloud?.label === 'string' ? cloud.label : 'unnamed cloud' };
        if (cloud?.url === vendor.url) {
          // Already in hand; counted as unread if it holds no reading. The
          // parser gets it either way and reports that cloud as unknown.
          if (!isReadableZscalerCloud(payload)) markUnread(part);
          docs.push({ label: cloud?.label, data: payload });
          continue;
        }
        // A missing cloud is a null document, which the parser reports.
        const data = await readExtra(cloud?.url, part, isReadableZscalerCloud);
        docs.push({ label: cloud?.label, data: data === undefined ? null : data });
      }
      payload = docs;
    }

    // Concur's service catalogue lives on a separate endpoint, found by reading
    // the status page's network log. Without it the row listed services only
    // while something was broken, and showed nothing at all when healthy.
    if (vendor.type === 'concur' && vendor.componentsUrl) {
      // The catalogue is advisory; incidents still decide severity.
      const catalogue = await readExtra(vendor.componentsUrl, null, (doc) => doc !== null && typeof doc === 'object');
      if (catalogue !== undefined) opts.serviceCatalogue = catalogue;
    }

    // Concur needs a second, optional payload; a failed banner must not sink it.
    if (vendor.type === 'concur' && vendor.bannerUrl) {
      // A failed banner must not sink the vendor.
      const banner = await readExtra(vendor.bannerUrl, { what: 'the issue banner' }, (doc) =>
        typeof doc?.data?.display === 'boolean',
      );
      if (banner !== undefined) opts.banner = banner;
    }

    const record = JSON_ADAPTERS[vendor.type](payload, opts);
    return finish(extraWarnings.length ? { ...record, warnings: [...(record.warnings ?? []), ...extraWarnings] } : record);
  } catch (error) {
    return unknownRecord(name, `adapter threw: ${error?.message ?? String(error)}`, opts);
  }
}

/**
 * Run a full collection pass.
 *
 * Throws on invalid configuration — deliberately. A run with no vendors would
 * otherwise write an empty snapshot that renders as a fully green board, which
 * is the worst possible failure for a monitoring tool. Better to fail the run
 * loudly and leave the previous snapshot in place.
 *
 * @param {{vendors: object[]}} config
 * @param {object} ctx
 * @param {(url: string, init?: any) => Promise<any>} ctx.fetchFn
 * @param {() => Date} [ctx.now]
 * @param {number} [ctx.timeoutMs] deadline for each try but the last
 * @param {number} [ctx.lastAttemptTimeoutMs] deadline for the last try; default 2.5x timeoutMs, never shorter than it
 * @returns {Promise<{records: any[], checkedAt: string, total: number, impacted: number, unknown: number, warnings: string[], retried: {url: string, attempt: number, ms: number}[], retriedOk: number, waitable: string[], incomplete: string[], usedExtraDocuments: string[]}>}
 *   `waitable`: names of the vendors whose required fetch failed in a way that
 *   asking again a minute later could fix (see fetchWithRetry). A composite is
 *   listed when any one of its sources is, whatever its row's severity.
 *   `incomplete`: names of the vendors that were NOT read in full — the row
 *   is unknown, a composite has an unverified source, or an extra document
 *   could not be read. "Could not be read" includes a document that answers
 *   200, parses, and holds no reading: every readExtra call site says what a
 *   reading looks like (worklist #132 closed that hole on 2026-10-02).
 *   `usedExtraDocuments`: names of the vendors for which any extra document
 *   was fetched, successfully or not. A vendor in neither list was read whole
 *   from one document per source.
 */
export async function collect(config, ctx) {
  const {
    fetchFn,
    now = () => new Date(),
    timeoutMs = DEFAULT_TIMEOUT_MS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    retryBudget = DEFAULT_RETRY_BUDGET,
    subrequestBudget = DEFAULT_SUBREQUEST_BUDGET,
  } = ctx ?? {};
  // Never shorter than the normal deadline, whatever a caller passes.
  const lastAttemptTimeoutMs = Math.max(
    timeoutMs,
    ctx?.lastAttemptTimeoutMs ?? timeoutMs * LAST_ATTEMPT_PATIENCE,
  );

  if (!config || !Array.isArray(config.vendors)) {
    throw new Error('collect: config.vendors must be an array');
  }
  if (config.vendors.length === 0) {
    throw new Error('collect: no vendors configured — refusing to write an empty (all-green) snapshot');
  }
  if (typeof fetchFn !== 'function') {
    throw new Error('collect: a fetchFn must be injected');
  }

  const checkedAt = now().toISOString();

  // Count EVERY subrequest by wrapping fetchFn itself, rather than incrementing
  // at each call site. Call sites were the original bug: the retry path was
  // metered while base attempts, fallbacks and the advisory second calls
  // (Concur's banner, Google's catalogue, Coalition's Instatus components) were not, so
  // the run had no bound at all. Wrapping the injected function means a new
  // fetch site cannot be added later without being counted.
  const meter = { spent: 0, max: subrequestBudget, denied: 0 };
  const meteredFetch = async (url, init) => {
    if (meter.spent >= meter.max) {
      meter.denied += 1;
      throw new Error(BUDGET_EXHAUSTED);
    }
    meter.spent += 1;

    // EVERY fetch gets a deadline, whether or not the call site set one
    // (audit finding M3). The advisory second calls — component lists, the
    // Concur banner, the per-data-centre documents — passed no signal, so one
    // hung endpoint held the whole invocation open until the runtime killed
    // it: nothing written, no alert, a silent stall. Enforcing the deadline
    // here, like the budget, means a future call site cannot escape it.
    const deadline =
      init?.signal == null &&
      typeof AbortSignal !== 'undefined' &&
      typeof AbortSignal.timeout === 'function'
        ? { ...init, signal: AbortSignal.timeout(timeoutMs) }
        : init;
    return fetchFn(url, deadline);
  };

  // Concurrent by design (finding M5). allSettled is belt-and-braces: collectOne
  // already swallows its own failures, but a bug there must still not lose rows.
  // Shared, mutable retry budget. Bounds total subrequests for the whole run.
  const budget = { remaining: retryBudget };
  // One entry per fetch that failed at least once and then answered.
  const retried = [];
  // Vendors whose required fetch failed in a way worth another look.
  const waitable = new Set();
  // Vendors that were not read in full: an extra document that could not be
  // read (readExtra), a composite with an unverified source, and (added
  // below) any vendor whose row is unknown.
  const incomplete = new Set();
  // Vendors for which an extra document was fetched at all.
  const usedExtra = new Set();

  const settled = await Promise.allSettled(
    config.vendors.map((v) => {
      const ctx = { fetchFn: meteredFetch, now, timeoutMs, lastAttemptTimeoutMs, retryDelayMs, budget, retried, waitable, incomplete, usedExtra };
      return v?.type === 'composite' ? collectComposite(v, ctx) : collectOne(v, ctx);
    }),
  );

  const records = settled.map((outcome, i) =>
    outcome.status === 'fulfilled'
      ? outcome.value
      : unknownRecord(config.vendors[i]?.name ?? 'unknown', `collector error: ${outcome.reason}`, { now }),
  );

  // A plain vendor is incomplete exactly when its row is unknown; a composite
  // was marked above, where its sources are still visible.
  for (const r of records) {
    if (r.severity === SEVERITY.UNKNOWN) incomplete.add(r.vendor);
  }

  records.sort(compareRecords);

  const unknown = records.filter((r) => r.severity === SEVERITY.UNKNOWN).length;
  const impacted = records.filter(
    (r) => r.severity !== SEVERITY.OPERATIONAL && r.severity !== SEVERITY.UNKNOWN,
  ).length;

  const warnings = records.flatMap((r) => (r.warnings ?? []).map((w) => `${r.vendor}: ${w}`));

  // An exhausted budget is an OPERATOR fault, not a vendor one. Without this,
  // it presents as N unrelated vendors having simultaneous outages -- which is
  // exactly how it presented on 2026-07-31, and why it went unnoticed: nothing
  // distinguished "we stopped asking" from "they are down".
  if (meter.denied > 0) {
    warnings.unshift(
      `collector: subrequest budget of ${meter.max} exhausted; ${meter.denied} request(s) were never made. ` +
        `Affected vendors are reported unknown but were NOT checked. Reduce vendors per shard or raise SHARD_COUNT.`,
    );
  }

  return {
    records,
    checkedAt,
    total: records.length,
    impacted,
    unknown,
    warnings,
    subrequests: meter.spent,
    budgetExhausted: meter.denied > 0,
    retried,
    retriedOk: retried.length,
    // In config order, so a caller's log line is stable.
    waitable: config.vendors.map((v) => v?.name).filter((name) => waitable.has(name)),
    incomplete: config.vendors.map((v) => v?.name).filter((name) => incomplete.has(name)),
    usedExtraDocuments: config.vendors.map((v) => v?.name).filter((name) => usedExtra.has(name)),
  };
}

export { rank };
