import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { renderDashboard, esc, safeUrl, formatChicago, humanizeWarning } from '../../src/worker/render.js';

// Audit finding M4. Every field on this page is third-party content from ~35
// vendor status pages. A compromised or merely sloppy vendor page is untrusted
// input, and the render boundary is where it enters a PUBLIC site. The
// predecessor's stripHtml_ was a display cleaner mistaken for a sanitizer --
// harmless writing into a spreadsheet cell, a real vulnerability here.

const record = (over = {}) => ({
  vendor: 'V',
  service: 'V',
  severity: 'operational',
  incidentName: '',
  description: '',
  sourceUrl: '',
  components: [],
  warnings: [],
  checkedAt: '2026-07-30T12:00:00.000Z',
  ...over,
});

describe('esc', () => {
  it('escapes every HTML-significant character', () => {
    expect(esc(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });

  it('renders null and undefined as empty, not as the words', () => {
    expect(esc(null)).toBe('');
    expect(esc(undefined)).toBe('');
  });
});

describe('renderDashboard — vendor content is never trusted', () => {
  it('escapes a script tag in an incident name', () => {
    const html = renderDashboard({
      records: [record({ severity: 'degraded', incidentName: '<script>alert(1)</script>' })],
      meta: null,
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('escapes markup in a description', () => {
    const html = renderDashboard({
      records: [record({ description: '<img src=x onerror=alert(1)>' })],
      meta: null,
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });

  it('escapes a component name broken out as a child', () => {
    const html = renderDashboard({
      records: [
        record({
          severity: 'major_outage',
          components: [{ name: '"><svg onload=alert(1)>', severity: 'major_outage' }],
        }),
      ],
      meta: null,
    });
    expect(html).not.toContain('<svg onload');
    expect(html).toContain('&lt;svg');
  });

  it('escapes content injected into the search haystack attribute', () => {
    const html = renderDashboard({
      records: [record({ vendor: '" onmouseover="alert(1)' })],
      meta: null,
    });
    expect(html).not.toContain('onmouseover="alert(1)"');
    expect(html).toContain('&quot;');
  });

  it('escapes a warning string', () => {
    const html = renderDashboard({ records: [record({ warnings: ['<b>bold</b>'] })], meta: null });
    expect(html).not.toContain('<b>bold</b>');
  });

  it('escapes the checked-at timestamp read back from storage', () => {
    const html = renderDashboard({
      records: [record()],
      meta: { checked_at: '"><script>x</script>' },
    });
    expect(html).not.toContain('<script>x</script>');
  });
});

describe('renderDashboard — presentation contract', () => {
  it('reports the impacted count in the headline', () => {
    const html = renderDashboard({
      records: [record({ severity: 'major_outage' }), record({ vendor: 'W', service: 'W' })],
      meta: null,
    });
    expect(html).toContain('1 service impacted');
  });

  it('says all operational when nothing is wrong', () => {
    expect(renderDashboard({ records: [record()], meta: null })).toContain('All systems operational');
  });

  it('does not count UNKNOWN as impacted, but does disclose it', () => {
    const html = renderDashboard({ records: [record({ severity: 'unknown' })], meta: null });
    expect(html).toContain('1 unchecked');
  });

  it('does not surface healthy components in the always-visible list', () => {
    const html = renderDashboard({
      records: [record({ components: [{ name: 'Subservice', severity: 'operational' }] })],
      meta: null,
    });
    // Healthy children live only inside the collapsed <details>, never in the
    // affected list above it.
    const beforeDetails = html.slice(0, html.indexOf('<details'));
    expect(beforeDetails).not.toContain('Subservice');
    expect(html).toContain('all healthy');
  });

  it('breaks out only the unhealthy children by default', () => {
    const html = renderDashboard({
      records: [
        record({
          severity: 'partial_outage',
          components: [
            { name: 'BrokenBit', severity: 'major_outage' },
            { name: 'FineBit', severity: 'operational' },
          ],
        }),
      ],
      meta: null,
    });
    const beforeDetails = html.slice(0, html.indexOf('<details'));
    expect(beforeDetails).toContain('BrokenBit');
    expect(beforeDetails).not.toContain('FineBit');
  });

  it('emits a nonce on the inline script when given one', () => {
    const html = renderDashboard({ records: [record()], meta: null, nonce: 'abc123' });
    expect(html).toContain('<script nonce="abc123">');
  });

  it('reuses the site chrome, stylesheet and shared theme control', () => {
    const html = renderDashboard({ records: [record()], meta: null });
    // Site header + footer so the page reads as part of briangreenberg.net.
    expect(html).toContain('class="wordmark"');
    expect(html).toContain('href="/writing/"');
    // Same stylesheet and theme script -> shared appearance preference.
    expect(html).toContain('href="/assets/site.css"');
    expect(html).toContain('src="/assets/js/theme.js"');
    expect(html).toContain('data-mode="system"');
    expect(html).toContain('data-mode="light"');
    expect(html).toContain('data-mode="dark"');
  });

  it.each([
    // The turn of the year is judged in Chicago, like the site's own "Chicago" footer.
    ['2026-12-31T23:59:00-06:00', '2026'],
    ['2027-01-01T00:00:00-06:00', '2027'],
    ['2031-07-15T12:00:00-05:00', '2031'],
  ])('dates the footer copyright by the current year (%s)', (at, year) => {
    const html = renderDashboard({ records: [record()], meta: null, now: () => new Date(at) });
    expect(html).toContain(`<span>© 2008–${year} Brian Greenberg · Chicago</span>`);
  });

  it('shows the site header link to this page, marked current, after the menu, with the same mark as the heading', () => {
    const html = renderDashboard({ records: [record()], meta: null });
    const doc = new JSDOM(html).window.document;
    const links = [...doc.querySelectorAll('header.site a.status-link')];
    expect(links).toHaveLength(1);
    const [link] = links;
    expect(link.getAttribute('href')).toBe('/service-status');
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.textContent.trim()).toBe('Cloud Status');
    expect(link.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
    expect(link.previousElementSibling.matches('nav.main')).toBe(true);
    const mark = doc.querySelector('h1 svg.vs-mark');
    expect(mark.querySelectorAll('circle')).toHaveLength(3);
    expect(link.querySelector('svg').innerHTML).toBe(mark.innerHTML);
    expect(doc.querySelectorAll('header.site [aria-current]')).toHaveLength(1);
  });

  it('includes a skip link and a labelled search input for keyboard users', () => {
    const html = renderDashboard({ records: [record()], meta: null });
    expect(html).toContain('class="skip"');
    expect(html).toContain('<label for="vs-q"');
  });

  it('styles status colours for both themes, with the explicit override winning', () => {
    const html = renderDashboard({ records: [record()], meta: null });
    expect(html).toContain('prefers-color-scheme: dark');
    expect(html).toContain(':root[data-theme="dark"]');
    expect(html).toContain(':root:not([data-theme="light"])');
  });
});

// Regression: the deployed Worker rendered "All systems operational" against an
// EMPTY board before the first collection had run. Zero records means nothing
// was checked -- reporting that as health is exactly the false-green failure
// this rewrite exists to eliminate (findings H1, H4, H6, H7). Caught on the
// first live deploy, 2026-07-31.
describe('renderDashboard — an empty board is not a healthy board', () => {
  it('does NOT claim all systems operational when there are no records', () => {
    const html = renderDashboard({ records: [], meta: null });
    expect(html).not.toContain('All systems operational');
  });

  it('says explicitly that no data has been collected', () => {
    const html = renderDashboard({ records: [], meta: null });
    expect(html).toMatch(/no status data|awaiting first collection/i);
  });

  it('marks the empty state as unknown, not ok', () => {
    const html = renderDashboard({ records: [], meta: null });
    expect(html).toContain('headline--unknown');
  });
});

// A dashboard that shows hour-old data as though it were current is the same
// silent rot in a different place: the collector can stop and the page keeps
// looking fine. This is the dead-man's switch for our own cron.
describe('renderDashboard — staleness is surfaced', () => {
  const fresh = '2026-07-31T12:00:00.000Z';
  const record = { vendor: 'V', service: 'V', severity: 'operational', incidentName: '', description: '', sourceUrl: '', components: [], warnings: [], checkedAt: fresh };

  it('does not warn when the snapshot is recent', () => {
    const html = renderDashboard({
      records: [record],
      meta: { checked_at: fresh },
      now: () => new Date('2026-07-31T12:05:00.000Z'),
    });
    expect(html).not.toMatch(/may be stale/i);
  });

  it('warns when the snapshot is older than two collection intervals', () => {
    const html = renderDashboard({
      records: [record],
      meta: { checked_at: fresh },
      now: () => new Date('2026-07-31T13:30:00.000Z'),
    });
    expect(html).toMatch(/may be stale/i);
  });
});

// The Worker answers on both briangreenberg.net and *.workers.dev. Letting a
// search engine index the workers.dev address would create a duplicate page
// competing with the real one.
describe('renderDashboard — only the canonical host is indexable', () => {
  const r = [{ vendor: 'V', service: 'V', severity: 'operational', incidentName: '', description: '', sourceUrl: '', components: [], warnings: [], checkedAt: '2026-07-31T12:00:00.000Z' }];

  it('allows indexing on the canonical host', () => {
    const html = renderDashboard({ records: r, meta: null, host: 'briangreenberg.net' });
    expect(html).toContain('content="index, follow"');
  });

  it('blocks indexing on the workers.dev address', () => {
    const html = renderDashboard({ records: r, meta: null, host: 'vendor-dashboard.gsysd.workers.dev' });
    expect(html).toContain('content="noindex, nofollow"');
  });

  it('points canonical at the real URL regardless of which host served it', () => {
    const html = renderDashboard({ records: r, meta: null, host: 'vendor-dashboard.gsysd.workers.dev' });
    expect(html).toContain('href="https://briangreenberg.net/service-status"');
  });
});

// Vendor status pages are linked from each card. `sourceUrl` comes FROM the
// vendor payload, so it is untrusted input that is stored in D1 and replayed to
// every visitor — a javascript: URL in an href would be stored XSS.
describe('safeUrl — vendor-supplied URLs are validated before use in href', () => {
  it('permits http and https', () => {
    expect(safeUrl('https://status.example.com')).toBe('https://status.example.com/');
    expect(safeUrl('http://status.example.com/x')).toBe('http://status.example.com/x');
  });

  it('rejects javascript:, data: and vbscript:', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeUrl('vbscript:msgbox')).toBe('');
  });

  it('rejects malformed input without throwing', () => {
    expect(safeUrl('not a url')).toBe('');
    expect(safeUrl('')).toBe('');
    expect(safeUrl(null)).toBe('');
    expect(safeUrl(42)).toBe('');
  });
});

describe('renderDashboard — vendor status page links', () => {
  const withUrl = (sourceUrl) => ({
    vendor: 'V', service: 'V', severity: 'operational', incidentName: '',
    description: '', sourceUrl, components: [], warnings: [],
    checkedAt: '2026-07-31T12:00:00.000Z',
  });

  it('links the service name to the vendor status page', () => {
    const html = renderDashboard({ records: [withUrl('https://status.example.com')], meta: null });
    expect(html).toContain('href="https://status.example.com/"');
    expect(html).toContain('rel="noopener nofollow"');
    expect(html).toContain('target="_blank"');
  });

  it('renders plain text rather than a link when the URL is unsafe', () => {
    const html = renderDashboard({ records: [withUrl('javascript:alert(1)')], meta: null });
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).toContain('<span class="vs-name">V</span>');
  });

  it('renders plain text when the vendor supplied no URL', () => {
    const html = renderDashboard({ records: [withUrl('')], meta: null });
    expect(html).toContain('<span class="vs-name">V</span>');
  });
});

// Requirement: clicking a service expands ALL of its components, not just the
// affected ones — e.g. Google -> Docs, Sheets, Meet, GCP.
describe('renderDashboard — expandable component list', () => {
  const rec = (components, severity = 'operational') => ({
    vendor: 'Google', service: 'Google', severity, incidentName: '', description: '',
    sourceUrl: '', components, warnings: [], checkedAt: '2026-07-31T12:00:00.000Z',
  });

  it('discloses every component inside a native <details>', () => {
    const html = renderDashboard({
      records: [rec([
        { name: 'Gmail', severity: 'operational' },
        { name: 'Drive', severity: 'operational' },
        { name: 'Meet', severity: 'operational' },
      ])],
      meta: null,
    });
    expect(html).toContain('<details');
    const details = html.slice(html.indexOf('<details'));
    expect(details).toContain('Gmail');
    expect(details).toContain('Drive');
    expect(details).toContain('Meet');
  });

  it('summarises the component count and how many are affected', () => {
    const html = renderDashboard({
      records: [rec([
        { name: 'Gmail', severity: 'major_outage' },
        { name: 'Drive', severity: 'operational' },
      ], 'major_outage')],
      meta: null,
    });
    expect(html).toMatch(/2 components · 1 affected/);
  });

  it('says all healthy when nothing is affected', () => {
    const html = renderDashboard({ records: [rec([{ name: 'Gmail', severity: 'operational' }])], meta: null });
    expect(html).toMatch(/1 component · all healthy/);
  });

  // OpenAI, 2026-11-25: the page indicator said degraded (the badge was right) while every component the feed
  // listed was operational (the affected one, in a Codex group the feed leaves out), and the card said "24
  // components · all healthy" under a Degraded badge. A row that is not green never says all healthy.
  it('never says all healthy on a row that is not green, even when no listed component is affected', () => {
    for (const severity of ['degraded', 'partial_outage', 'major_outage', 'maintenance', 'unknown']) {
      const html = renderDashboard({ records: [rec([{ name: 'Gmail', severity: 'operational' }], severity)], meta: null });
      expect(html, severity).not.toContain('all healthy');
      expect(html, severity).toMatch(/1 component · none listed as affected/);
    }
  });

  it('omits the disclosure entirely for a vendor with no components', () => {
    const html = renderDashboard({ records: [rec([])], meta: null });
    expect(html).not.toContain('<details');
  });

  it('makes component names searchable so "gmail" finds Google', () => {
    const html = renderDashboard({ records: [rec([{ name: 'Gmail', severity: 'operational' }])], meta: null });
    expect(html).toMatch(/data-search="[^"]*gmail[^"]*"/);
  });
});

describe('renderDashboard — timestamp', () => {
  const rec = { vendor: 'V', service: 'V', severity: 'operational', incidentName: '', description: '', sourceUrl: '', components: [], warnings: [], checkedAt: '2026-07-31T17:45:00.000Z' };

  it('renders Chicago time server-side so it is meaningful without JavaScript', () => {
    const html = renderDashboard({
      records: [rec],
      meta: { checked_at: '2026-07-31T17:45:00.000Z' },
      now: () => new Date('2026-07-31T17:50:00.000Z'),
    });
    // 17:45 UTC is 12:45 PM CDT.
    expect(html).toMatch(/12:45\s*PM\s*CDT/);
  });

  it('emits a machine-readable datetime the client can localise', () => {
    const html = renderDashboard({
      records: [rec],
      meta: { checked_at: '2026-07-31T17:45:00.000Z' },
      now: () => new Date('2026-07-31T17:50:00.000Z'),
    });
    expect(html).toContain('<time id="vs-checked" datetime="2026-07-31T17:45:00.000Z"');
  });

  it('formatChicago returns empty for an unparseable timestamp', () => {
    expect(formatChicago('not-a-date')).toBe('');
  });
});

describe('renderDashboard — favicon', () => {
  // The site has no /favicon.ico, so without an explicit link the browser
  // falls back to a 404 and the tab shows a blank icon.
  const html = renderDashboard({ records: [], meta: null });

  it('declares the board\'s own tab icon: SVG first, then a PNG fallback', () => {
    const svg = html.indexOf('<link rel="icon" href="/service-status/favicon.svg" type="image/svg+xml">');
    const png = html.indexOf('<link rel="icon" href="/service-status/favicon-48.png" sizes="48x48" type="image/png">');
    expect(svg).toBeGreaterThan(-1);
    expect(png).toBeGreaterThan(svg);
    expect(html).toContain('<link rel="apple-touch-icon" href="/service-status/apple-touch-icon.png">');
    expect(html).not.toContain('/assets/img/favicon.png');
  });

  it('every icon and card the page links exists in public/, where the Worker serves static files', () => {
    const linked = [
      ...html.matchAll(/<link rel="(?:icon|apple-touch-icon)" href="(\/service-status\/[^"]+)"/g),
      ...html.matchAll(/<meta (?:property="og:image"|name="twitter:image") content="https:\/\/briangreenberg\.net(\/service-status\/[^"]+)"/g),
    ].map((m) => m[1]);
    expect(linked).toHaveLength(5);
    for (const path of linked) expect(existsSync(`public${path}`), path).toBe(true);
  });

  it('the icon is a static drawing: no script, no style, nothing external, nothing that reads state', () => {
    const svg = readFileSync('public/service-status/favicon.svg', 'utf8');
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 64 64">/);
    expect(svg).not.toMatch(/<script|<style|href=|url\(|@media|<animate|<set\b|on[a-z]+=/i);
    expect(svg.match(/<circle /g)).toHaveLength(3);
  });

  it('the tab icon never changes with the board\'s state (Brian, 2026-11-13)', () => {
    const icons = (h) => h.match(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g);
    const calm = icons(html);
    expect(calm).toHaveLength(3);
    const boards = [
      [record({ severity: 'major_outage' })],
      [record({ severity: 'degraded' }), record({ vendor: 'W', severity: 'partial_outage' })],
      [record({ severity: 'unknown' })],
      [record({ severity: 'maintenance' })],
    ];
    for (const records of boards) {
      expect(icons(renderDashboard({ records, meta: null }))).toEqual(calm);
    }
  });

  it('keeps the old share card file, because a cached link preview still points at it', () => {
    expect(existsSync('public/service-status/card.jpg')).toBe(true);
  });
});

// Warnings serve two audiences. "fetch returned HTTP 404" tells an operator what
// happened and tells a visitor nothing; config-drift notes are pure maintenance
// signal. The raw strings stay in /api/status and the logs.
describe('humanizeWarning', () => {
  it('translates an HTTP error into plain language', () => {
    expect(humanizeWarning('fetch returned HTTP 404')).toMatch(/did not return a status/i);
    expect(humanizeWarning('fetch returned HTTP 404')).not.toMatch(/HTTP|404|fetch/);
  });

  it('distinguishes a vendor-side failure from a missing response', () => {
    expect(humanizeWarning('fetch returned HTTP 503')).toMatch(/having trouble/i);
  });

  it('translates unreachability', () => {
    expect(humanizeWarning('fetch failed: ECONNRESET')).toMatch(/could not be reached/i);
    expect(humanizeWarning('fetch failed: ECONNRESET')).not.toMatch(/ECONNRESET/);
  });

  it('translates a shape change', () => {
    expect(humanizeWarning('response was not valid JSON')).toMatch(/changed how it publishes/i);
  });

  it('HIDES operator-only maintenance warnings', () => {
    expect(humanizeWarning('configured component "DNS" matched no component in the live payload')).toBeNull();
    expect(humanizeWarning('incident names sub-service "X" ... catalog may be out of date')).toBeNull();
  });

  it('passes through text already written for readers', () => {
    const note = 'Covers Microsoft consumer services. Business services such as Exchange are only reported inside each organization\'s own admin center.';
    expect(humanizeWarning(note)).toBe(note);
  });
});

describe('renderDashboard — warnings shown to readers', () => {
  const rec = (warnings) => ({
    vendor: 'Microsoft', service: 'Microsoft', severity: 'unknown',
    incidentName: '', description: 'Status could not be determined.',
    sourceUrl: '', components: [], warnings, checkedAt: '2026-07-31T12:00:00.000Z',
  });

  it('never shows raw HTTP diagnostics on the page', () => {
    const html = renderDashboard({ records: [rec(['fetch returned HTTP 404'])], meta: null });
    expect(html).not.toContain('fetch returned HTTP 404');
    expect(html).toMatch(/did not return a status/i);
  });

  it('renders no warning line at all when every warning is operator-only', () => {
    const html = renderDashboard({
      records: [rec(['configured component "DNS" matched no component in the live payload'])],
      meta: null,
    });
    // Scope to the card: the class name also appears in the stylesheet.
    const card = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
    expect(card).not.toContain('vs-warn');
    expect(card).not.toContain('DNS');
  });
});

// Worklist #132: a row that could only be read in part keeps its verified
// status, and the card says what is missing. The engine writes that note for
// readers and puts it first, because the card shows one warning line.
describe('renderDashboard — a vendor read only in part', () => {
  const note = '1 of 4 data centers could not be read (EU2). The status shown is from the other 3.';
  const record = {
    vendor: 'Concur', service: 'Concur', severity: 'operational',
    incidentName: '', description: 'All 11 services report normal.',
    sourceUrl: 'https://open.concur.com/',
    components: [
      { name: 'Expense', severity: 'operational', description: '' },
      { name: 'Data center EU2', severity: 'unknown', description: 'Could not be read.' },
    ],
    warnings: [note],
    checkedAt: '2026-10-02T12:00:00.000Z',
  };
  const card = () => {
    const html = renderDashboard({ records: [record], meta: null });
    return html.slice(html.indexOf('<article'), html.indexOf('</article>'));
  };

  it('the note reaches the card word for word', () => {
    expect(humanizeWarning(note)).toBe(note);
    expect(card()).toContain(`<p class="vs-warn">${note}</p>`);
  });

  it('the card shows the FIRST warning: the note, not the adapter detail behind it', () => {
    const html = renderDashboard({
      records: [{ ...record, warnings: [note, 'cloud "ZDX · zdxcloud.net" returned no readable status', 'incidents.json unavailable; judged on components alone'] }],
      meta: null,
    });
    const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
    expect(article).toContain(`<p class="vs-warn">${note}</p>`);
    expect(article).not.toContain('zdxcloud');
    expect(article).not.toContain('incidents.json');
  });

  it('no configured cloud label or data-centre name trips the rewriting of operator warnings', () => {
    // humanizeWarning rewrites text containing "abort", "not found", "fetch
    // failed" and the like. A label containing one would turn the note into
    // "could not be reached" on an Operational card.
    const config = JSON.parse(readFileSync(new URL('../../config/vendors.json', import.meta.url), 'utf8'));
    const labels = [
      ...config.vendors.find((v) => v.name === 'Zscaler').clouds.map((c) => c.label),
      ...config.vendors.find((v) => v.name === 'Concur').statusUrls.map((u) => new URL(u).searchParams.get('data_center').toUpperCase()),
    ];
    expect(labels).toHaveLength(12);
    for (const label of labels) {
      const text = `1 of 8 clouds could not be read (${label}). The status shown is from the other 7.`;
      expect(humanizeWarning(text), label).toBe(text);
    }
  });

  it('the notes for one missing document and for many clouds pass through too', () => {
    for (const text of [
      'The component list could not be read. The status shown does not include it.',
      '7 of 8 clouds could not be read (ZIA · zscalerone.net, ZIA · zscalertwo.net, ZIA · zscalerthree.net, ZIA · zscloud.net and 3 more). The status shown is from the other 1.',
      "Concur's US2 data center could not be read, so its status is not shown.",
      '1 incident in the list carries no status, so it cannot be told from an active one',
      '110 incidents in the list carry no status, so they cannot be told from active ones',
      'unrecognized status "wobbly" on "Expense"',
    ]) {
      expect(humanizeWarning(text)).toBe(text);
    }
  });

  it('the row still reads Operational, and the unread data centre is listed with the affected components', () => {
    const html = card();
    expect(html).toContain('vs-card--ok');
    const affected = html.slice(html.indexOf('<ul class="vs-children">'), html.indexOf('</ul>'));
    expect(affected).toContain('Data center EU2');
    expect(affected).not.toContain('Expense');
  });
});

// This page defaults to dark, unlike the rest of the site which follows the
// system. The theme key is SHARED with briangreenberg.net, so the default must
// not be persisted - writing it would change the whole site's default.
describe('renderDashboard — dark by default', () => {
  const html = () => renderDashboard({ records: [], meta: null, nonce: 'n1' });

  it('renders the document dark before any script runs', () => {
    // Attribute, not the whole tag: other attributes legitimately live here
    // too (data-ga4-id for the site's consent gate), and a theme assertion
    // should not fail because one was added.
    expect(html()).toMatch(/<html[^>]+data-theme="dark"/);
  });

  it('seeds dark only when the visitor has no stored preference', () => {
    expect(html()).toMatch(/if \(!localStorage\.getItem\('bgnet-theme'\)\)/);
  });

  it('NEVER writes the default to the shared storage key', () => {
    // setItem must appear nowhere in the seeding logic; persisting would change
    // briangreenberg.net's default too.
    const seed = html().slice(0, html().indexOf('/assets/js/theme.js'));
    expect(seed).not.toContain('setItem');
  });

  it('falls back to dark when storage is unavailable', () => {
    expect(html()).toMatch(/catch[\s\S]{0,80}setAttribute\('data-theme', 'dark'\)/);
  });
});

describe('renderDashboard — logo placement', () => {
  const rec = {
    vendor: 'GitHub', service: 'GitHub', severity: 'operational', incidentName: '',
    description: '', sourceUrl: 'https://www.githubstatus.com', components: [],
    warnings: [], checkedAt: '2026-07-31T12:00:00.000Z',
  };

  // The mark leads the row: it is the identity anchor, at the position the eye
  // starts. Placing it after the name arrives too late to aid recognition.
  it('renders the mark BEFORE the vendor name', () => {
    const html = renderDashboard({ records: [rec], meta: null });
    const head = html.slice(html.indexOf('<div class="vs-head">'), html.indexOf('</h2>'));
    expect(head).toContain('vs-logo');
    expect(head.indexOf('vs-logo')).toBeLessThan(head.indexOf('GitHub'));
  });

  // Status is already carried by the card's coloured border AND the pill text,
  // so the dot was redundant beside a mark.
  it('replaces the status dot when a mark exists', () => {
    const html = renderDashboard({ records: [rec], meta: null });
    const head = html.slice(html.indexOf('<div class="vs-head">'), html.indexOf('</h2>'));
    expect(head).not.toContain('vs-dot--');
  });

  it('KEEPS the dot for a vendor with no mark, so no row loses its glyph', () => {
    const html = renderDashboard({
      records: [{ ...rec, vendor: 'NoSuchVendor', service: 'NoSuchVendor' }], meta: null,
    });
    const head = html.slice(html.indexOf('<div class="vs-head">'), html.indexOf('</h2>'));
    expect(head).toContain('vs-dot--');
    expect(head).not.toContain('vs-logo');
  });
});

describe('renderDashboard — logo legibility on both themes', () => {
  const html = () => renderDashboard({
    records: [{ vendor: 'Anthropic', service: 'Anthropic', severity: 'operational', incidentName: '',
      description: '', sourceUrl: '', components: [], warnings: [], checkedAt: '2026-07-31T12:00:00.000Z' }],
    meta: null,
  });

  // Several vendor favicons are dark marks on transparency (measured below 0.28
  // luminance) and would vanish on this page, which defaults to dark.
  it('gives every mark a chip so dark logos remain legible', () => {
    expect(html()).toMatch(/\.vs-logo\s*\{[^}]*background:\s*#ffffff/);
  });

  it('softens the chip in light mode rather than showing a white block', () => {
    expect(html()).toMatch(/data-theme="light"\]\s*\.vs-logo\s*\{[^}]*rgba\(0,0,0,\.03\)/);
  });

  it('constrains every mark to one fixed box so sizes look proportional', () => {
    const css = html();
    expect(css).toMatch(/\.vs-logo\s*\{[^}]*width:\s*24px[^}]*height:\s*24px/);
    expect(css).toMatch(/\.vs-logo\s*\{[^}]*object-fit:\s*contain/);
  });

  it('does not cap the narrative narrower than the cards', () => {
    expect(html()).not.toMatch(/\.vs-intro\s*\{[^}]*max-width/);
  });
});

// The site shares with plain intent links and no third-party SDKs; this page
// must not undercut that privacy posture.
describe('renderDashboard — sharing', () => {
  const rec = { vendor: 'GitHub', service: 'GitHub', severity: 'operational', incidentName: '',
    description: '', sourceUrl: '', components: [], warnings: [], checkedAt: '2026-07-31T12:00:00.000Z' };
  const html = (over = {}) => renderDashboard({ records: [rec], meta: null, ...over });

  it('emits og and twitter tags with an ABSOLUTE image url', () => {
    const h = html();
    expect(h).toContain('property="og:image" content="https://briangreenberg.net/service-status/card-is-it-down.jpg"');
    expect(h).toContain('name="twitter:image" content="https://briangreenberg.net/service-status/card-is-it-down.jpg"');
    // The alt text says what the card shows, title first.
    expect(h.match(/(?:og:image:alt|twitter:image:alt)" content="Is It Down\? Live status for the cloud and SaaS services we depend on/g)).toHaveLength(2);
    expect(h).toContain('name="twitter:card" content="summary_large_image"');
    expect(h).toContain('property="og:image:width" content="1200"');
    expect(h).toContain('og:image:alt');
  });

  it('describes the LIVE board so a share during an incident does not claim all-clear', () => {
    const impacted = { ...rec, severity: 'major_outage' };
    expect(html({ records: [impacted] })).toMatch(/og:description[^>]*1 currently impacted/);
    expect(html()).toMatch(/og:description[^>]*All operational/);
  });

  it('shares with plain intent links and no third-party script', () => {
    const h = html();
    expect(h).toContain('linkedin.com/sharing/share-offsite');
    expect(h).toContain('bsky.app/intent/compose');
    // No SDK loaders.
    expect(h).not.toMatch(/platform\.twitter\.com|connect\.facebook\.net|platform\.linkedin\.com/);
  });

  it('gives every row a stable anchor instead of 41 share widgets', () => {
    const h = html();
    // The id is the deep-link surface. The visible "#" glyph that used to
    // advertise it was removed 2026-08-03 (read as an artifact on both touch
    // and desktop); /service-status#github still works.
    expect(h).toContain('<article id="github"');
    // One share bar for the page, not one per service.
    expect(h.match(/class="share-bar/g)).toHaveLength(1);
  });
});

describe('rows are deep-linkable without a visible permalink glyph', () => {
  // Two reports about the same "#": a phone showed it on tap (sticky hover,
  // 2026-08-01) and a desktop showed it on hover (by design, 2026-08-03).
  // Twice-misread means the affordance failed: it reads as a rendering
  // artifact next to the status pill, and its only job was advertising a
  // deep link the card id already provides. The glyph is gone; the
  // capability is not.
  const doc = () => renderDashboard({
    records: [{ vendor: '1Password', service: '1Password', severity: 'operational',
                incidentName: '', description: 'All good', sourceUrl: 'https://status.1password.com',
                components: [], warnings: [], checkedAt: '2026-08-03T14:00:00.000Z' }],
    meta: null,
  });

  it('emits no permalink glyph anywhere', () => {
    expect(doc()).not.toContain('vs-anchor');
    // Nor the bare character in card markup, which is what a reader saw.
    expect(doc()).not.toMatch(/aria-label="Link to /);
  });

  it('still gives every card a stable id, so existing deep links keep working', () => {
    expect(doc()).toContain('id="1password"');
  });

  it('still emphasises a deep-linked row on arrival', () => {
    expect(doc()).toMatch(/\.vs-card:target\s*\{[^}]*box-shadow/);
  });
});

describe('per-component detail', () => {
  // Reported 2026-08-01: "AWS doesn't seem to be breaking down what the
  // specific failure is. It just is a general label." The adapters HAD been
  // filling in per-component descriptions — AWS's event-log excerpt naming the
  // affected regions and what happened, Oracle's and Azure DevOps' affected
  // regions, IBM's incident title — and childLi dropped them on the floor. A
  // reader saw "Multiple services / Degraded" and nothing about the failure.
  const withChild = (child) =>
    renderDashboard({
      records: [
        record({
          vendor: 'AWS',
          severity: 'degraded',
          components: [child],
        }),
      ],
      meta: { checked_at: '2026-08-01T12:00:00.000Z' },
      now: () => new Date('2026-08-01T12:01:00.000Z'),
    });

  // Assert on the ELEMENT, not the class name: the stylesheet in the same
  // document also mentions `vs-child-detail`, so a document-wide check passes
  // whether or not anything is actually rendered.
  const DETAIL_EL = '<p class="vs-child-detail">';

  it('renders the detail of an impacted component', () => {
    const html = withChild({
      name: 'Multiple services',
      severity: 'degraded',
      description: 'UAE — The Region has suffered damage and is unavailable.',
    });
    expect(html).toContain(DETAIL_EL);
    expect(html).toContain('suffered damage');
  });

  it('escapes the detail, which is third-party text', () => {
    const html = withChild({
      name: 'X',
      severity: 'degraded',
      description: '<img src=x onerror=alert(1)>',
    });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img');
  });

  it('renders NO detail element for a healthy component', () => {
    // A healthy component's description is empty by construction; emitting the
    // element anyway would put an empty box under all 268 AWS services.
    const html = withChild({ name: 'Amazon S3', severity: 'operational', description: '' });
    expect(html).not.toContain(DETAIL_EL);
  });

  it('renders no detail element when an impacted component has none', () => {
    const html = withChild({ name: 'X', severity: 'degraded', description: '' });
    expect(html).not.toContain(DETAIL_EL);
  });
});
