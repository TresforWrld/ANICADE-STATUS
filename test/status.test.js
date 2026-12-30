'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp, uptimePercent } = require('../server.js');

let stub;
let stubPort;
let app;
let base;
let historyPath;

before(async () => {
  // Local stub target: /ok returns 200, anything else 500.
  stub = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('ok');
    } else {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('boom');
    }
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  stubPort = stub.address().port;

  historyPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'anicade-status-')), 'history.json');
  app = createApp({
    config: {
      title: 'ANICADE STATUS',
      checkIntervalMs: 60000,
      timeoutMs: 2000,
      services: [
        { name: 'Stub Up', url: `http://127.0.0.1:${stubPort}/ok`, description: 'always up' },
        { name: 'Stub Down', url: `http://127.0.0.1:${stubPort}/fail`, description: 'always 500' },
      ],
    },
    historyPath,
  });
  const address = await app.start(0);
  base = `http://127.0.0.1:${address.port}`;
  await app.checkAll();
});

after(async () => {
  await app.stop();
  await new Promise((resolve) => stub.close(resolve));
});

test('GET / serves the glass status page', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /ANICADE/);
  assert.match(html, /#0B1C2D/i);
  assert.match(html, /#00BFFF/i);
  assert.match(html, /Orbitron/);
  assert.match(html, /\/api\/status/);
});

test('GET /api/status reports up and down stub services', async () => {
  const res = await fetch(`${base}/api/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.overall, 'degraded');
  assert.equal(data.services.length, 2);
  const up = data.services.find((s) => s.name === 'Stub Up');
  const down = data.services.find((s) => s.name === 'Stub Down');
  assert.equal(up.status, 'up');
  assert.equal(up.statusCode, 200);
  assert.equal(typeof up.responseMs, 'number');
  assert.equal(up.uptimePercent, 100);
  assert.ok(up.checks >= 1);
  assert.ok(up.lastCheckedAt);
  assert.equal(down.status, 'down');
  assert.equal(down.statusCode, 500);
  assert.equal(down.uptimePercent, 0);
});

test('GET /api/history returns recorded checks and filters by service', async () => {
  const res = await fetch(`${base}/api/history?service=${encodeURIComponent('Stub Up')}`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.history.length >= 1);
  assert.ok(data.history.every((e) => e.service === 'Stub Up' && e.ok === true));

  const all = await (await fetch(`${base}/api/history?limit=5`)).json();
  assert.ok(all.history.length >= 2 && all.history.length <= 5);
});

test('history is persisted to data/history.json path', () => {
  const saved = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
  assert.ok(Array.isArray(saved));
  assert.ok(saved.length >= 2);
  assert.ok(saved.every((e) => e.service && e.checkedAt));
});

test('unknown route is 404 and /healthz is ok', async () => {
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  const health = await (await fetch(`${base}/healthz`)).json();
  assert.deepEqual(health, { ok: true });
});

test('uptimePercent math', () => {
  assert.equal(uptimePercent([]), null);
  assert.equal(uptimePercent([{ ok: true }, { ok: true }]), 100);
  assert.equal(uptimePercent([{ ok: true }, { ok: false }]), 50);
  assert.equal(uptimePercent([{ ok: true }, { ok: true }, { ok: false }]), 66.67);
});
