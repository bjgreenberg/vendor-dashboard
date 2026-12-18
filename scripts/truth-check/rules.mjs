/**
 * Truth-check rules — the second opinion behind the board.
 *
 * The monitors that existed before this (dead-man, endpoint-rot) validate
 * plumbing: is the collector running, is a vendor stuck at `unknown`. Nothing
 * checked the claim itself — "we render operational, the vendor says incident".
 * That gap produced the 2026-08-28 Google misreport (PR #123): an open Google
 * Chat incident rendered as "37 components · all healthy" because the adapter
 * filed SERVICE_INFORMATION under cleared.
 *
 * This module is DELIBERATELY NOT THE ADAPTER. It reads each vendor's own
 * verdict the simplest way that vendor offers — a page-level indicator, the
 * states of the components the operator declared in scope, or (Google) an
 * incident with no end time — from the raw payload, by a different code path,
 * with no severity vocabulary shared with src/engine/. If the adapter and this
 * rule disagree, one of them is wrong, and a human decides which.
 *
 * What it does NOT do: vote on incidents for statuspage vendors. The settled
 * decision (CLAUDE.md, KnowBe4 precedent) is that incidents inform context and
 * never severity; open incidents are reported as evidence so the disagreement
 * issue carries them, but the verdict comes from the vendor's indicator. Google
 * publishes no indicator, so there an incident with no `end` IS the verdict.
 *
 * Runtime-agnostic: pure functions over parsed payloads. Fetching lives in
 * run.mjs; the workflow decides what to do with the result. The readers for
 * the non-Statuspage platforms live in vendor-rules.mjs (worklist #124).
 */

import {
  appleVerdict, awsVerdict, concurVerdict, regionLensVerdict, docusignVerdict, ibmVerdict, metaVerdict,
  msConsumerVerdict, msPostVerdict, adoVerdict, oktaVerdict, signalVerdict, betterStackVerdict,
  salesforceVerdict, zscalerCloudVerdict, worstOf,
} from './vendor-rules.mjs';

/** Composite source types the second opinion can read, and how. */
const SOURCE_READERS = {
  'microsoft-consumer': msConsumerVerdict,
  'azure-post': msPostVerdict,
  'microsoft-admin': msPostVerdict,
  'azure-devops': adoVerdict,
};

/** Verdicts: 'fine' | 'trouble' | 'unreadable' | 'uncovered'. */

const STATUSPAGE_HEALTHY_INDICATOR = 'none';
const STATUSPAGE_OPEN_INCIDENT = (i) => i && i.status !== 'resolved' && i.status !== 'postmortem';

/**
 * Vendor prose is third-party bytes of any length with any whitespace; the
 * evidence line is one Markdown bullet. Collapse and cap it.
 * @param {unknown} text @param {number} [max]
 */
const brief = (text, max = 140) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/**
 * Raw feeds the second opinion needs for a vendor. Empty = not covered: the
 * rule refuses to guess at a platform it does not understand, and the report
 * says so in its coverage count instead of reading it as agreement.
 * @param {any} vendor a config/vendors.json entry
 * @returns {string[]}
 */
export function probeUrlsFor(vendor) {
  switch (vendor?.type) {
    case 'statuspage': {
      // Region prefixes on a Statuspage vendor are not reproduced; Discord's
      // regionGroups lens is (regionLensVerdict, 2026-09-30).
      const scope = vendor.scope;
      if (scope && scope.regionPrefixes) return [];
      return vendor.url ? [vendor.url] : [];
    }
    case 'instatus':
    case 'sorryapp':
    case 'google':
    case 'apple':
    case 'aws':
    case 'ibm-cloud':
    case 'metastatus':
    case 'okta':
    case 'signal':
    case 'betterstack':
    case 'salesforce':
      return vendor.url ? [vendor.url] : [];
    case 'concur-status': {
      const urls = Array.isArray(vendor.statusUrls) && vendor.statusUrls.length ? vendor.statusUrls : [vendor.url];
      return urls.filter(Boolean);
    }
    case 'docusign':
      return vendor.url && vendor.incidentsUrl ? [vendor.url, vendor.incidentsUrl] : [];
    case 'zscaler': {
      const clouds = Array.isArray(vendor.clouds) && vendor.clouds.length ? vendor.clouds.map((c) => c?.url) : [vendor.url];
      return clouds.every(Boolean) ? clouds : [];
    }
    case 'oracle': {
      // The configured feed is the 1.6 MB components document; the page-level
      // indicator lives in a 173-byte sibling on the same host — an independent
      // document, which is exactly what a second opinion wants.
      try {
        return [`${new URL(vendor.url).origin}/api/v2/status.json`];
      } catch {
        return [];
      }
    }
    case 'composite': {
      const sources = Array.isArray(vendor.sources) ? vendor.sources : [];
      const readable = (s) => s?.url && (s.type === 'statuspage' || Object.hasOwn(SOURCE_READERS, s.type));
      if (sources.length === 0 || !sources.every(readable)) return [];
      return sources.map((s) => s.url);
    }
    default:
      return [];
  }
}

/**
 * @param {string[]} evidence
 * @param {'fine'|'trouble'|'unreadable'} verdict
 * @param {string[]} [unreadableEvidence] why each source that could not be read
 *   failed, for a vendor read from more than one feed. Trouble outranks
 *   unreadable in the verdict (a false green must still be caught), so this is
 *   how a dark source stays visible to the unreadable-feed alert (ai-review
 *   37269c9a: the alert closed while SSA still timed out).
 */
const opinion = (verdict, evidence, urls, unreadableEvidence = []) => ({ covered: true, verdict, evidence, urls, unreadableEvidence });

/** @param {any} body */
const isError = (body) => body == null || typeof body !== 'object' || 'error' in body;

/**
 * One statuspage summary.json, judged by the vendor's page indicator — or,
 * for a component/group-scoped vendor, by the states of the in-scope
 * components only (the operator has declared what matters; the page indicator
 * carries PoP re-routing the settled decision ignores).
 * @param {any} payload
 * @param {any} scope
 * @param {string} label
 */
function statuspageVerdict(payload, scope, label) {
  if (isError(payload)) return { verdict: 'unreadable', evidence: [`${label}: ${payload?.error ?? 'no payload'}`] };
  const incidents = Array.isArray(payload.incidents) ? payload.incidents.filter(STATUSPAGE_OPEN_INCIDENT) : [];
  const incidentNote = incidents.length
    ? `${incidents.length} open incident(s): ${incidents.map((i) => brief(i.name ?? '?', 80)).join('; ')}`
    : 'no open incidents';

  if (scope && (scope.components || scope.groups)) {
    const components = Array.isArray(payload.components) ? payload.components : [];
    const groupIds = new Set(
      components.filter((c) => c?.group && (scope.groups ?? []).includes(c.name)).map((c) => c.id),
    );
    const wanted = new Set(scope.components ?? []);
    const inScope = components.filter(
      (c) => c && !c.group && (wanted.has(c.name) || (c.group_id && groupIds.has(c.group_id))),
    );
    if (inScope.length === 0) {
      return { verdict: 'unreadable', evidence: [`${label}: scope matched no components`] };
    }
    const bad = inScope.filter((c) => c.status !== 'operational');
    const summary = `${label}: ${inScope.length} in-scope components, ${bad.length} not operational` +
      (bad.length ? ` (${bad.map((c) => `${c.name}=${c.status}`).join(', ')})` : '') + `; ${incidentNote}`;
    return { verdict: bad.length ? 'trouble' : 'fine', evidence: [summary] };
  }

  const indicator = payload?.status?.indicator;
  if (typeof indicator !== 'string' || indicator === '') {
    return { verdict: 'unreadable', evidence: [`${label}: no status.indicator`] };
  }
  const description = payload?.status?.description ? ` (${payload.status.description})` : '';
  return {
    verdict: indicator === STATUSPAGE_HEALTHY_INDICATOR ? 'fine' : 'trouble',
    evidence: [`${label}: indicator=${indicator}${description}; ${incidentNote}`],
  };
}

/**
 * The vendor's own verdict, read the dumbest way that vendor offers.
 * Never throws: an unreadable payload is `unreadable`, an unsupported
 * platform is `uncovered`.
 * @param {any} vendor a config/vendors.json entry
 * @param {Record<string, any>} bodies parsed body per probed URL ({error} on failure;
 *   {error, text} for a body that is not JSON — HTML and JavaScript feeds)
 * @param {number} [now] epoch ms, for readers that compare event times (Apple, Docusign)
 */
export function secondOpinion(vendor, bodies, now = Date.now()) {
  const urls = probeUrlsFor(vendor);
  if (urls.length === 0) return { covered: false, verdict: 'uncovered', evidence: [], urls };
  const body = bodies?.[urls[0]];

  switch (vendor.type) {
    case 'statuspage': {
      const r = vendor.scope?.regionGroups
        ? regionLensVerdict(body, vendor.name, vendor.scope.regionGroups)
        : statuspageVerdict(body, vendor.scope, vendor.name);
      return opinion(r.verdict, r.evidence, urls);
    }
    case 'composite': {
      const results = vendor.sources.map((s) => {
        const label = `${vendor.name}/${s.group ?? s.url}`;
        return s.type === 'statuspage' ? statuspageVerdict(bodies?.[s.url], s.scope, label) : SOURCE_READERS[s.type](bodies?.[s.url], label);
      });
      const evidence = results.flatMap((r) => r.evidence);
      const unreadableEvidence = results.filter((r) => r.verdict === 'unreadable').flatMap((r) => r.evidence);
      const worst = results.some((r) => r.verdict === 'trouble')
        ? 'trouble'
        : unreadableEvidence.length
          ? 'unreadable'
          : 'fine';
      return opinion(worst, evidence, urls, unreadableEvidence);
    }
    case 'instatus': {
      const status = body?.page?.status;
      if (isError(body) || typeof status !== 'string') return opinion('unreadable', [`${vendor.name}: no page.status`], urls);
      return opinion(status === 'UP' ? 'fine' : 'trouble', [`${vendor.name}: page.status=${status}`], urls);
    }
    case 'sorryapp': {
      const state = body?.page?.state;
      if (isError(body) || typeof state !== 'string') return opinion('unreadable', [`${vendor.name}: no page.state`], urls);
      return opinion(state.toLowerCase() === 'operational' ? 'fine' : 'trouble', [`${vendor.name}: page.state=${state}`], urls);
    }
    case 'google': {
      if (!Array.isArray(body)) return opinion('unreadable', [`${vendor.name}: incidents feed is not an array`], urls);
      const open = body.filter((i) => i && !i.end);
      if (open.length === 0) return opinion('fine', [`${vendor.name}: ${body.length} incidents, all with an end time`], urls);
      return opinion(
        'trouble',
        [`${vendor.name}: ${open.length} incident(s) with no end: ${open.map((i) => `${brief(i.service_name ?? '?', 40)} — ${brief(i.external_desc ?? i.id ?? '?')}`).join('; ')}`],
        urls,
      );
    }
    case 'oracle': {
      const r = statuspageVerdict(body, undefined, vendor.name);
      return opinion(r.verdict, r.evidence, urls);
    }
    case 'apple': {
      const r = appleVerdict(body, vendor.name, now);
      return opinion(r.verdict, r.evidence, urls);
    }
    case 'aws': {
      const r = awsVerdict(body, vendor.name, vendor.scope?.regionPrefixes);
      return opinion(r.verdict, r.evidence, urls);
    }
    case 'concur-status': {
      const r = concurVerdict(urls.map((u) => bodies?.[u]), vendor.name, urls);
      return opinion(r.verdict, r.evidence, urls, r.unreadableEvidence);
    }
    case 'docusign': {
      const r = docusignVerdict(body, bodies?.[urls[1]], vendor.name, now);
      return opinion(r.verdict, r.evidence, urls, r.unreadableEvidence);
    }
    case 'zscaler': {
      const labels = Array.isArray(vendor.clouds) && vendor.clouds.length ? vendor.clouds.map((c) => c.label) : [vendor.name];
      const r = worstOf(urls.map((u, i) => zscalerCloudVerdict(bodies?.[u], `${vendor.name}/${labels[i] ?? u}`)));
      return opinion(r.verdict, r.evidence, urls, r.unreadableEvidence);
    }
    case 'ibm-cloud':
    case 'metastatus':
    case 'okta':
    case 'signal':
    case 'betterstack':
    case 'salesforce': {
      const read = { 'ibm-cloud': ibmVerdict, metastatus: metaVerdict, okta: oktaVerdict, signal: signalVerdict, betterstack: betterStackVerdict, salesforce: salesforceVerdict }[vendor.type];
      const r = read(body, vendor.name);
      return opinion(r.verdict, r.evidence, urls);
    }
    default:
      return { covered: false, verdict: 'uncovered', evidence: [], urls };
  }
}

const BOARD_TROUBLE = new Set(['degraded', 'partial_outage', 'major_outage', 'maintenance']);

/**
 * The board against the second opinions.
 *
 * `falseGreen` is the disagreement that alerts: the board renders
 * `operational` while the vendor's own verdict is trouble. `overCautious`
 * (board says trouble, vendor says fine) is information — a lagging clear or
 * a scope decision — and never pages anyone. `unknown` rows are the
 * endpoint-rot watchdog's business and are skipped here.
 *
 * @param {Array<{vendor: string, severity: string}>} records the board (/api/status)
 * @param {Map<string, ReturnType<typeof secondOpinion>>} opinions by vendor name
 */
export function compare(records, opinions) {
  const falseGreen = [];
  const overCautious = [];
  const unreadable = [];
  const unreadableDetail = [];
  const partlyUnreadable = [];
  const uncovered = [];
  let covered = 0;
  let agreed = 0;
  for (const r of records) {
    const o = opinions.get(r.vendor);
    if (!o || !o.covered) {
      // Counted from the BOARD, like every other number here — a vendor in
      // config but not (yet) on the board is not "uncovered", it is absent.
      uncovered.push(r.vendor);
      continue;
    }
    covered += 1;
    if (o.verdict === 'unreadable') {
      unreadable.push(r.vendor);
      unreadableDetail.push({ vendor: r.vendor, evidence: o.evidence, urls: o.urls });
      continue;
    }
    // Read in part: the verdict stands and is compared below, but a source
    // could not be read, so the unreadable-feed alert must still count it.
    // Never in `unreadable`: that list skips the comparison and is the stamp's count.
    if (o.unreadableEvidence?.length) {
      partlyUnreadable.push({ vendor: r.vendor, evidence: o.unreadableEvidence, urls: o.urls });
    }
    if (r.severity === 'unknown') continue;
    if (r.severity === 'operational' && o.verdict === 'trouble') {
      falseGreen.push({ vendor: r.vendor, rendered: r.severity, evidence: o.evidence, urls: o.urls });
    } else if (BOARD_TROUBLE.has(r.severity) && o.verdict === 'fine') {
      overCautious.push({ vendor: r.vendor, rendered: r.severity, evidence: o.evidence, urls: o.urls });
    } else {
      agreed += 1;
    }
  }
  return { falseGreen, overCautious, unreadable, unreadableDetail, partlyUnreadable, uncovered, covered, total: records.length, agreed };
}
