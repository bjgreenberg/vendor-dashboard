import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseStatuspage } from '../../../src/engine/adapters/statuspage.js';
import { SEVERITY } from '../../../src/engine/severity.js';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url), 'utf8'));

const opts = (over = {}) => ({ vendor: 'Test', sourceUrl: 'https://example.test', ...over });

/** The committed vendor config, for tests that pin a row's repoint. */
const vendorsConfig = JSON.parse(
  readFileSync(new URL('../../../config/vendors.json', import.meta.url), 'utf8'),
);

describe('parseStatuspage — healthy vendors', () => {
  it('reports operational when the vendor is entirely clear', () => {
    const r = parseStatuspage(fixture('GitHub'), opts({ vendor: 'GitHub' }));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.vendor).toBe('GitHub');
  });
});

// Audit finding M2. The predecessor derived status ONLY from incidents, further
// filtered to impact !== "none". A vendor that flips components to major_outage
// without opening an incident therefore reported "Systems operational."
describe('parseStatuspage — component-driven outages (M2)', () => {
  it('detects a real outage from the live payload', () => {
    const r = parseStatuspage(fixture('Anthropic-outage'), opts({ vendor: 'Anthropic' }));
    expect(r.severity).toBe(SEVERITY.MAJOR_OUTAGE);
  });

  it('REGRESSION: still detects the outage when NO incident is open', () => {
    // Same real payload, incidents[] emptied. Under the old incident-only logic
    // this returned "Operational" while 4 of 6 components were major_outage.
    const r = parseStatuspage(fixture('Anthropic-outage-no-incident'), opts({ vendor: 'Anthropic' }));
    expect(r.severity).toBe(SEVERITY.MAJOR_OUTAGE);
    expect(r.severity).not.toBe(SEVERITY.OPERATIONAL);
  });

  it('reads the page-level indicator, which the predecessor never consulted', () => {
    const payload = fixture('Anthropic-outage-no-incident');
    expect(payload.status.indicator).toBe('major');
    const r = parseStatuspage(payload, opts());
    expect(r.severity).not.toBe(SEVERITY.OPERATIONAL);
  });
});

// Audit finding H3, and decision D1 (Cloudflare = services only).
describe('parseStatuspage — scoping (H3)', () => {
  const cloudflare = fixture('Cloudflare');

  it('reports operational when every in-scope service is healthy, ignoring edge-PoP noise', () => {
    const r = parseStatuspage(
      cloudflare,
      opts({ vendor: 'Cloudflare', scope: { groups: ['Cloudflare Sites and Services'] } }),
    );
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
  });

  it('a configured scope overrides the page indicator — the user declared what matters', () => {
    // Cloudflare's own indicator is "minor" because of re-routed PoPs. With
    // services-only scope configured, that must NOT drag the row amber.
    expect(cloudflare.status.indicator).toBe('minor');
    const r = parseStatuspage(
      cloudflare,
      opts({ scope: { groups: ['Cloudflare Sites and Services'] } }),
    );
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
  });

  it('without scope, falls back to the vendor indicator and reports the noise', () => {
    const r = parseStatuspage(cloudflare, opts({ vendor: 'Cloudflare' }));
    expect(r.severity).not.toBe(SEVERITY.OPERATIONAL);
  });

  it('surfaces config-drift warnings from scoping (L4)', () => {
    const r = parseStatuspage(cloudflare, opts({ scope: { components: ['Workers', 'DNS'] } }));
    expect(r.warnings.join(' ')).toMatch(/DNS/);
  });
});

// The mirror-image error: KnowBe4's own indicator says none, but an incident
// about their online store made the predecessor render the row Degraded.
describe('parseStatuspage — incidents inform context, never severity', () => {
  const knowbe4 = fixture('KnowBe4');

  it('does not mark a vendor down for an incident its own indicator calls none', () => {
    expect(knowbe4.status.indicator).toBe('none');
    expect(knowbe4.incidents[0].impact).toBe('major');
    const r = parseStatuspage(knowbe4, opts({ vendor: 'KnowBe4' }));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
  });

  it('still surfaces the incident name so the context is not lost', () => {
    const r = parseStatuspage(knowbe4, opts({ vendor: 'KnowBe4' }));
    expect(r.incidentName).toMatch(/purchasing page/i);
  });
});

// Alteryx, 2026-12-29: "Operational" stood above "Microsoft sign-in unavailable
// for some connectors", and nothing on the card said why both were there. The
// vendor's own feed gives that incident's impact as "none", so the card says so.
describe('parseStatuspage — an open incident the vendor lists as no impact', () => {
  const BODY = 'The built-in sign-in option is currently unavailable for some connectors.';
  const incident = (over = {}) => ({
    id: 'i1', name: 'Microsoft sign-in unavailable for some connectors', status: 'identified', impact: 'none', components: [],
    incident_updates: [{ body: BODY }], ...over,
  });
  const page = (incidents, over = {}) => ({
    page: { url: 'https://status.example.test' },
    status: { indicator: 'none', description: 'All Systems Operational' },
    components: [{ id: 'c1', name: 'Designer', status: 'operational' }],
    incidents, ...over,
  });
  const read = (payload, vendor = 'Alteryx') => parseStatuspage(payload, opts({ vendor }));

  it('says so before the vendor\'s own text, and the row stays green', () => {
    const r = read(page([incident()]));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.incidentName).toBe('Microsoft sign-in unavailable for some connectors');
    expect(r.description).toBe(`Its status page lists this as no impact. ${BODY}`);
    expect(r.warnings).toEqual([]);
  });

  // SendGrid's row reads Twilio's page, and an incident there that names no
  // component stays on the card. "SendGrid lists this" would name the wrong
  // company, so the line credits the page. Real scope, recorded payload.
  it("credits the status page, not the vendor: SendGrid's row reads Twilio's page", () => {
    const entry = vendorsConfig.vendors.find((v) => v.name === 'SendGrid');
    expect(entry?.scope).toBeTruthy();
    const payload = { ...fixture('Twilio-sendgrid-20261201'), incidents: [incident()] };
    const r = parseStatuspage(payload, opts({ vendor: 'SendGrid', scope: entry.scope }));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.description).toBe(`Its status page lists this as no impact. ${BODY}`);
  });

  it.each([
    ['minor', 'minor'], ['major', 'major'], ['critical', 'critical'], ['maintenance', 'maintenance'],
    ['a word we do not know', 'negligible'], ['null', null], ['an empty string', ''], ['the wrong case', 'None'],
  ])('claims nothing when the impact is %s', (_label, impact) => {
    const r = read(page([incident({ impact })]));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.description).toBe(BODY);
  });

  it('claims nothing when the feed has no impact field', () => {
    const { impact, ...noField } = incident();
    expect(impact).toBe('none');
    expect(read(page([noField])).description).toBe(BODY);
  });

  it('claims nothing for KnowBe4: green row, incident of major impact (recorded payload)', () => {
    expect(read(fixture('KnowBe4'), 'KnowBe4').description).not.toMatch(/no impact/);
  });

  it('speaks for the incident on the card, not for another one', () => {
    const other = incident({ id: 'i2', name: 'Slow exports', impact: 'minor', incident_updates: [{ body: 'Exports are slow.' }] });
    expect(read(page([other, incident()])).description).toBe('Exports are slow.');
  });

  it.each([
    ['resolved', { status: 'resolved' }],
    ['a metadata placeholder', { name: '_maintenance' }],
  ])('an incident that is not shown (%s) adds nothing', (_label, over) => {
    expect(read(page([incident(over)])).description).toBe('All Systems Operational');
  });

  it('adds nothing on a row that is not green: "no impact" must not sit under a Degraded badge', () => {
    const r = read(page([incident()], { components: [{ id: 'c1', name: 'Designer', status: 'degraded_performance' }] }));
    expect(r.severity).toBe(SEVERITY.DEGRADED);
    expect(r.description).toBe(BODY);
  });
});

// Audit finding H4: fail closed. A parse failure must never render as green.
describe('parseStatuspage — malformed input fails closed (H4)', () => {
  it('returns UNKNOWN, not OPERATIONAL, for a null payload', () => {
    const r = parseStatuspage(null, opts());
    expect(r.severity).toBe(SEVERITY.UNKNOWN);
  });

  it('returns UNKNOWN for a payload missing both status and components', () => {
    expect(parseStatuspage({}, opts()).severity).toBe(SEVERITY.UNKNOWN);
  });

  it('never throws on garbage', () => {
    expect(() => parseStatuspage({ status: 'not-an-object', components: 'nope' }, opts())).not.toThrow();
  });
});

describe('parseStatuspage — record shape', () => {
  it('emits the fields the dashboard sorts and renders on', () => {
    const r = parseStatuspage(fixture('GitHub'), opts({ vendor: 'GitHub' }));
    expect(r).toMatchObject({
      vendor: 'GitHub',
      severity: expect.any(String),
      description: expect.any(String),
      sourceUrl: expect.any(String),
      warnings: expect.any(Array),
    });
    expect(r.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('accepts an injected clock so the record is deterministic under test', () => {
    const r = parseStatuspage(fixture('GitHub'), opts({ now: () => new Date('2026-01-01T00:00:00Z') }));
    expect(r.checkedAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

// SHARED STATUS PAGES (2026-08-12). SendGrid decommissioned
// status.sendgrid.com — the stale CNAME serves a *.statuspage.io certificate
// and the Statuspage origin 302s to statuspage.io — and its status now lives
// as a slice of Twilio's page. RENAMED 2026-12-01 (watchdog issue #217):
// Twilio dropped the SendGrid branding and split every email surface into
// US/EU pairs — "SendGrid Mail Sending" became "MAIL SENDING US" and
// "MAIL SENDING EU", "SendGrid API" became "API US" and "API EU" — so the old
// scope matched nothing live and the row failed closed to unknown, as
// designed. The scope now carves out the US slice only (US-vantage decision
// 2026-08-03). These tests pin the properties that make a shared page honest:
// the scope sees SendGrid trouble, Twilio trouble cannot leak in, EU-only
// trouble never votes, and page-wide incident context is filtered to the
// scoped components.
describe('parseStatuspage — shared status page (SendGrid on Twilio)', () => {
  const entry = vendorsConfig.vendors.find((v) => v.name === 'SendGrid');
  const twilio = fixture('Twilio-sendgrid-20261201');
  // entry?.scope, not entry.scope: if the SendGrid entry is ever renamed or
  // removed, the suite must fail on the assertions below, not on a TypeError
  // while building options (Copilot review, PR #84).
  const sgOpts = () =>
    opts({ vendor: 'SendGrid', scope: entry?.scope, service: 'SendGrid' });

  const groupId = (payload, name) =>
    payload.components.find((c) => c.group && c.name === name)?.id;

  it('config points SendGrid at Twilio\'s page — status.sendgrid.com is decommissioned', () => {
    expect(entry, 'SendGrid entry missing from config/vendors.json').toBeDefined();
    expect(entry.url).toBe('https://status.twilio.com/api/v2/summary.json');
    expect(entry.scope, 'a shared page without a scope would report Twilio, not SendGrid').toBeTruthy();
  });

  it('the configured scope matches the renamed payload exactly — zero drift warnings', () => {
    const r = parseStatuspage(twilio, sgOpts());
    expect(r.warnings).toEqual([]);
    expect(r.severity).not.toBe(SEVERITY.UNKNOWN);
  });

  it('Twilio-only trouble and the minor page indicator do not leak into the SendGrid row', () => {
    // Live capture 2026-12-01: three open Twilio incidents (SMS Yemen, Voice
    // Philippines, Voice Egypt) hold the page indicator at "minor" while every
    // SendGrid slice is operational. The row must be green, and the description
    // must speak for the scope, not repeat the whole page's summary.
    expect(twilio.status.indicator).toBe('minor');
    const r = parseStatuspage(twilio, sgOpts());
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.description).toBe('All 13 monitored components operational.');
  });

  it('detects SendGrid trouble through the scope on the 248-component shared page', () => {
    const t = structuredClone(twilio);
    const mailUs = groupId(t, 'MAIL SENDING US');
    const smtp = t.components.find((c) => c.name === 'SMTP' && c.group_id === mailUs);
    smtp.status = 'degraded_performance';
    const r = parseStatuspage(t, sgOpts());
    expect(r.severity).toBe(SEVERITY.DEGRADED);
    expect(r.description).toBe('Affected: SMTP.');
  });

  it('US vantage: EU-only trouble never votes (decision 2026-08-03)', () => {
    // Break the entire EU slice — the MAIL SENDING EU group's children and
    // every ungrouped "… EU" SendGrid leaf. The row judges from the US slice
    // and must stay green.
    const t = structuredClone(twilio);
    const mailEu = groupId(t, 'MAIL SENDING EU');
    const webhooksEu = groupId(t, 'WEBHOOKS EU');
    for (const c of t.components) {
      if (c.group) continue;
      if (c.group_id === mailEu || c.group_id === webhooksEu || / EU$/.test(c.name)) {
        c.status = 'major_outage';
      }
    }
    const r = parseStatuspage(t, sgOpts());
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
  });

  it('scope selects the renamed SendGrid slices and none of Twilio\'s products', () => {
    const r = parseStatuspage(twilio, sgOpts());
    const names = r.components.map((c) => c.name);
    expect(names).toContain('SMTP'); // child of the "MAIL SENDING US" group
    expect(names).toContain('Event Webhooks'); // child of the "WEBHOOKS US" group
    expect(names).toContain('API US');
    expect(names).toContain('EMAIL ACTIVITY US');
    expect(names).not.toContain('Mailsend: Comms API'); // child of TWILIO EMAIL (Twilio's own email product)
    expect(names).not.toContain('Sender ID US East'); // Twilio messaging
    // A bare " US" suffix is NOT a SendGrid marker: other entries that joined
    // the page on 2026-12-01, never part of the SendGrid scope, use it too.
    // The scope lists exact names.
    expect(names).not.toContain('PUBLIC API US');
    expect(names).not.toContain('WEB INTERFACE US');
    expect(names).not.toContain('DATA INGESTION (TRACKING) API US');
  });

  it('the renamed scope is the same ten Statuspage components as before the rename, by id', () => {
    // Names changed; component ids did not. This is the evidence that the new
    // scope carves out what the old one did, and nothing else.
    const before = fixture('Twilio-sendgrid');
    const oldNames = [
      'SendGrid Mail Sending', 'SendGrid Webhooks',
      'SendGrid API', 'SendGrid Marketing Campaigns', 'SendGrid Legacy Marketing Campaigns',
      'SendGrid Website', 'SendGrid Statistics', 'SendGrid Email Activity',
      'SendGrid Partners', 'SendGrid Billing',
    ];
    const newNames = [...(entry?.scope?.groups ?? []), ...(entry?.scope?.components ?? [])];
    const ids = (payload, wanted) =>
      payload.components.filter((c) => wanted.includes(c.name)).map((c) => c.id).sort();
    expect(newNames).toHaveLength(10);
    expect(ids(before, oldNames)).toHaveLength(10);
    expect(ids(twilio, newNames)).toEqual(ids(before, oldNames));
  });

  it('page-wide incident context is filtered to the scoped components', () => {
    // All three open incidents in the capture name Twilio components only
    // (SMS and Voice regions); none may surface on the SendGrid card.
    const r = parseStatuspage(twilio, sgOpts());
    expect(r.incidentName).toBe('');
    expect(r.description).not.toMatch(/Yemen|Philippines|Vodafone/);
  });

  it('an incident naming a scoped SendGrid component surfaces on the card', () => {
    // The other half of the filter: Twilio's incidents stay out (above), and a
    // SendGrid one must come through. The capture holds no SendGrid incident,
    // so its SECOND incident is re-pointed at "API US": a filter that drops
    // everything shows none, and one that drops nothing shows the first.
    const t = structuredClone(twilio);
    const apiUs = t.components.find((c) => c.name === 'API US');
    t.incidents[1].components = [{ id: apiUs.id, name: apiUs.name }];
    const r = parseStatuspage(t, sgOpts());
    expect(r.incidentName).toBe(t.incidents[1].name);
    expect(r.incidentName).not.toBe('');
  });

  it('an incident naming NO components is kept — context informs, it never votes', () => {
    const anonymous = structuredClone(twilio);
    for (const i of anonymous.incidents) i.components = [];
    const r = parseStatuspage(anonymous, sgOpts());
    // First open incident by page order; unattributable context stays visible.
    expect(r.incidentName).toBe('SMS Delivery Delays and Failures from Twilio to MTN Yemen');
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
  });

  it('incident filtering does not apply to unscoped vendors', () => {
    const r = parseStatuspage(twilio, opts({ vendor: 'Twilio' }));
    expect(r.incidentName).toBe('SMS Delivery Delays and Failures from Twilio to MTN Yemen');
  });

  // THE RENAME FAILS CLOSED, BOTH WAYS (watchdog #217). A scope whose names no
  // longer exist must read unknown, never operational — this is exactly what
  // held the row at unknown for 6+ hours on 2026-12-01 instead of painting a
  // false green, and what will fire again on the next rename.
  it('REGRESSION: the pre-rename scope against the renamed page fails closed to unknown', () => {
    const preRename = {
      groups: ['SendGrid Mail Sending', 'SendGrid Webhooks'],
      components: ['SendGrid API', 'SendGrid Email Activity'],
    };
    const r = parseStatuspage(twilio, opts({ vendor: 'SendGrid', scope: preRename }));
    expect(r.severity).toBe(SEVERITY.UNKNOWN);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('the current scope against the pre-rename captures also fails closed', () => {
    for (const name of ['Twilio-sendgrid', 'Twilio-sendgrid-healthy']) {
      const r = parseStatuspage(fixture(name), sgOpts());
      expect(r.severity, name).toBe(SEVERITY.UNKNOWN);
    }
  });
});

// Perplexity left Instatus for incident.io on 2026-09-10 (`summary.json` began
// answering 404; the endpoint-rot watchdog filed #135). incident.io serves a
// Statuspage-compatible v2 API, so the row moves to the generic adapter. The
// config assertion pins the repoint; the fixture is the live payload recorded
// 2026-09-11.
describe('parseStatuspage — Perplexity after its incident.io move (#135)', () => {
  const perplexity = vendorsConfig.vendors.find((v) => v.name === 'Perplexity');

  it('is configured as a statuspage vendor on the /api/v2/summary.json path', () => {
    expect(perplexity, 'Perplexity entry missing from config/vendors.json').toBeDefined();
    expect(perplexity.type).toBe('statuspage');
    expect(perplexity.url).toBe('https://status.perplexity.com/api/v2/summary.json');
  });

  it('reports operational with its three components from the recorded payload', () => {
    const r = parseStatuspage(fixture('Perplexity-statuspage'), opts({ vendor: 'Perplexity' }));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.components.map((c) => c.name)).toEqual(['Website', 'App', 'Computer']);
  });
});

// Shared status pages, part 2 (2026-11-25). SendGrid rides Twilio's page; a
// Twilio SMS delay set the page summary to "Partially Degraded Service", and
// that whole-page text rendered under the green SendGrid pill.
describe('parseStatuspage — scoped description speaks only for the scope', () => {
  const sharedPage = () => ({
    page: { id: 'p', name: 'Twilio', url: 'https://status.twilio.com' },
    status: { indicator: 'minor', description: 'Partially Degraded Service' },
    components: [
      { id: 'g1', name: 'SendGrid Mail Sending', status: 'operational', group: true, components: ['c1'] },
      { id: 'c1', name: 'Mail Sending', status: 'operational', group_id: 'g1' },
      { id: 'c2', name: 'SendGrid API', status: 'operational' },
      { id: 'c3', name: 'SMS', status: 'degraded_performance' },
    ],
    incidents: [
      {
        name: 'Delay In Outbound SMS Send',
        status: 'investigating',
        impact: 'minor',
        components: [{ id: 'c3', name: 'SMS' }],
        incident_updates: [{ body: 'Users may experience delay in sending outbound SMS.' }],
      },
    ],
  });
  const scope = { groups: ['SendGrid Mail Sending'], components: ['SendGrid API'] };

  it('REGRESSION: a healthy scope never shows the whole page summary', () => {
    const r = parseStatuspage(sharedPage(), opts({ vendor: 'SendGrid', scope }));
    expect(r.severity).toBe(SEVERITY.OPERATIONAL);
    expect(r.description).not.toContain('Partially Degraded');
    expect(r.description).toBe('All 2 monitored components operational.');
  });

  it('the live SendGrid config reads the recorded shared page the same way', () => {
    // The 2026-12-01 capture IS tonight-shaped data: the whole-page summary
    // reads "Partially Degraded Service" (Twilio SMS/Voice incidents) while
    // every scoped SendGrid component is operational.
    const sg = vendorsConfig.vendors.find((v) => v.name === 'SendGrid');
    const live = fixture('Twilio-sendgrid-20261201');
    expect(live.status.description).toBe('Partially Degraded Service');
    const r = parseStatuspage(live, opts({ vendor: 'SendGrid', scope: sg.scope }));
    expect(r.description).not.toContain('Partially Degraded');
  });

  it('an unhealthy in-scope component keeps its own wording', () => {
    const p = sharedPage();
    p.components[2].status = 'partial_outage';
    const r = parseStatuspage(p, opts({ vendor: 'SendGrid', scope }));
    expect(r.severity).toBe(SEVERITY.PARTIAL_OUTAGE);
    expect(r.description).toBe('Affected: SendGrid API.');
  });

  it('an empty scoped selection fails closed and says so, never healthy', () => {
    const r = parseStatuspage(sharedPage(), opts({ vendor: 'SendGrid', scope: { components: ['Gone'] } }));
    expect(r.severity).toBe(SEVERITY.UNKNOWN);
    expect(r.description).toBe('None of the configured components were found on the vendor page.');
  });

  it('an unscoped vendor keeps the page summary unchanged', () => {
    const p = sharedPage();
    p.components = p.components.map((c) => ({ ...c, status: 'operational' }));
    p.incidents = [];
    const r = parseStatuspage(p, opts({ vendor: 'Twilio' }));
    expect(r.severity).not.toBe(SEVERITY.OPERATIONAL); // the minor indicator votes
    expect(r.description).toBe('Partially Degraded Service');
  });
});
