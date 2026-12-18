import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// run.mjs end to end against a local server (no network): the report it
// writes is what check.sh's unreadable-feed alert reads, and that alert skips
// itself when a list is missing. So a report key dropped here would switch the
// alert off with every other test still green (Claude review of #237).

const RUN = resolve(__dirname, '../../scripts/truth-check/run.mjs');
let server;
let base;
let dir;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/trouble.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: { indicator: 'major', description: 'Major outage' }, components: [], incidents: [] }));
    } else {
      res.writeHead(503);
      res.end('down');
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  dir = mkdtempSync(join(tmpdir(), 'truth-check-run-'));
});

afterAll(async () => {
  await new Promise((ok) => server.close(ok));
  rmSync(dir, { recursive: true, force: true });
});

// spawn, not spawnSync: the server answers on this process's event loop.
const runMjs = (args) =>
  new Promise((ok) => {
    const child = spawn(process.execPath, [RUN, ...args], { cwd: dir });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => ok({ code, out }));
  });

describe('run.mjs — the report check.sh reads', () => {
  it('a composite with one source in trouble and one dark: a false green, and the dark source in partlyUnreadable', async () => {
    const config = { vendors: [{ name: 'Gov', type: 'composite', sources: [
      { type: 'statuspage', url: `${base}/trouble.json`, group: 'Login' },
      { type: 'statuspage', url: `${base}/dark.json`, group: 'SSA' },
    ] }] };
    writeFileSync(join(dir, 'vendors.json'), JSON.stringify(config));
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ records: [{ vendor: 'Gov', severity: 'operational' }] }));
    const r = await runMjs(['status.json', 'vendors.json', '--out', 'report.json']);
    expect(r.code, r.out).toBe(0);
    const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8'));
    expect(report.falseGreen.map((f) => f.vendor)).toEqual(['Gov']);
    expect(report.unreadable).toEqual([]);
    expect(report.partlyUnreadable).toEqual([
      { vendor: 'Gov', evidence: ['Gov/SSA: HTTP 503'], urls: [`${base}/trouble.json`, `${base}/dark.json`] },
    ]);
    expect(r.out).toMatch(/partly unreadable — Gov: Gov\/SSA: HTTP 503/);
  });
});
