'use strict';

/**
 * ANICADE STATUS — zero-dependency uptime / status page.
 * Run: node server.js   (PORT env, default 3000)
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const DEFAULT_CONFIG_PATH = path.join(ROOT, 'config.json');
const DEFAULT_HISTORY_PATH = path.join(ROOT, 'data', 'history.json');
const MAX_HISTORY_PER_SERVICE = 500;

function loadConfig(configPath = process.env.CONFIG_PATH || DEFAULT_CONFIG_PATH) {
  const raw = fs.readFileSync(configPath, 'utf8');
  const config = JSON.parse(raw);
  if (!Array.isArray(config.services) || config.services.length === 0) {
    throw new Error('config.json must contain a non-empty "services" array');
  }
  for (const s of config.services) {
    if (!s.name || !s.url) throw new Error('each service needs "name" and "url"');
    // Validate URL early so a typo fails loudly at startup, not silently later.
    new URL(s.url);
  }
  return {
    title: config.title || 'ANICADE STATUS',
    checkIntervalMs: Number(config.checkIntervalMs) || 60000,
    timeoutMs: Number(config.timeoutMs) || 10000,
    services: config.services.map((s) => ({
      name: String(s.name),
      url: String(s.url),
      description: s.description ? String(s.description) : '',
    })),
  };
}

function loadHistory(historyPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return []; // missing or corrupt history file: start fresh, never crash
  }
}

function saveHistory(historyPath, history) {
  try {
    fs.mkdirSync(path.dirname(historyPath), { recursive: true });
    const tmp = `${historyPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(history, null, 2));
    fs.renameSync(tmp, historyPath);
  } catch (err) {
    console.error(`[anicade-status] could not save history: ${err.message}`);
  }
}

function trimHistory(history) {
  const byService = new Map();
  for (const entry of history) {
    if (!byService.has(entry.service)) byService.set(entry.service, []);
    byService.get(entry.service).push(entry);
  }
  const trimmed = [];
  for (const entries of byService.values()) {
    trimmed.push(...entries.slice(-MAX_HISTORY_PER_SERVICE));
  }
  return trimmed.sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
}

function uptimePercent(entries) {
  if (!entries.length) return null;
  const up = entries.filter((e) => e.ok).length;
  return Math.round((up / entries.length) * 10000) / 100;
}

/**
 * Create the status app. Options are injectable for tests:
 *   { config, historyPath, fetchImpl, persist }
 * Returns { server, checkAll, getStatus, getHistory, start, stop }.
 */
function createApp(options = {}) {
  const config = options.config || loadConfig(options.configPath);
  const historyPath = options.historyPath || DEFAULT_HISTORY_PATH;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const persist = options.persist !== false;
  let history = persist ? trimHistory(loadHistory(historyPath)) : [];
  let timer = null;
  let checking = false;

  async function checkService(service) {
    const started = Date.now();
    const entry = {
      service: service.name,
      url: service.url,
      ok: false,
      statusCode: null,
      responseMs: null,
      error: null,
      checkedAt: new Date().toISOString(),
    };
    try {
      const res = await fetchImpl(service.url, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(config.timeoutMs),
        headers: { 'user-agent': 'ANICADE-STATUS/1.0 (+https://anicadetech.xyz)' },
      });
      entry.statusCode = res.status;
      entry.ok = res.status >= 200 && res.status < 400;
      // Drain the body so sockets are released promptly.
      if (res.body && typeof res.body.cancel === 'function') {
        try { await res.body.cancel(); } catch { /* ignore */ }
      }
    } catch (err) {
      entry.error = err && err.name === 'TimeoutError'
        ? `timeout after ${config.timeoutMs}ms`
        : String((err && err.message) || err);
    }
    entry.responseMs = Date.now() - started;
    return entry;
  }

  async function checkAll() {
    if (checking) return getStatus();
    checking = true;
    try {
      const results = await Promise.all(config.services.map(checkService));
      history = trimHistory([...history, ...results]);
      if (persist) saveHistory(historyPath, history);
      return getStatus();
    } finally {
      checking = false;
    }
  }

  function getStatus() {
    const services = config.services.map((service) => {
      const entries = history.filter((e) => e.service === service.name);
      const latest = entries[entries.length - 1] || null;
      return {
        name: service.name,
        url: service.url,
        description: service.description,
        status: latest ? (latest.ok ? 'up' : 'down') : 'unknown',
        statusCode: latest ? latest.statusCode : null,
        responseMs: latest ? latest.responseMs : null,
        error: latest ? latest.error : null,
        lastCheckedAt: latest ? latest.checkedAt : null,
        checks: entries.length,
        uptimePercent: uptimePercent(entries),
      };
    });
    const anyDown = services.some((s) => s.status === 'down');
    const anyUnknown = services.some((s) => s.status === 'unknown');
    return {
      title: config.title,
      overall: anyDown ? 'degraded' : anyUnknown ? 'unknown' : 'operational',
      generatedAt: new Date().toISOString(),
      checkIntervalMs: config.checkIntervalMs,
      services,
    };
  }

  function getHistory({ service, limit } = {}) {
    let entries = history;
    if (service) entries = entries.filter((e) => e.service === service);
    const n = Math.min(Math.max(Number(limit) || 100, 1), 2000);
    return entries.slice(-n);
  }

  function sendJson(res, code, payload) {
    const body = JSON.stringify(payload, null, 2);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(body);
  }

  const server = http.createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'method not allowed' });
    }

    if (url.pathname === '/') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      return res.end(renderPage(config.title));
    }
    if (url.pathname === '/api/status') return sendJson(res, 200, getStatus());
    if (url.pathname === '/api/history') {
      return sendJson(res, 200, {
        generatedAt: new Date().toISOString(),
        history: getHistory({
          service: url.searchParams.get('service') || undefined,
          limit: url.searchParams.get('limit') || undefined,
        }),
      });
    }
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    return sendJson(res, 404, { error: 'not found' });
  });

  function start(port = Number(process.env.PORT) || 3000) {
    return new Promise((resolve) => {
      server.listen(port, () => {
        // First check immediately, then on the configured interval.
        checkAll().catch((err) => console.error(`[anicade-status] check failed: ${err.message}`));
        timer = setInterval(() => {
          checkAll().catch((err) => console.error(`[anicade-status] check failed: ${err.message}`));
        }, config.checkIntervalMs);
        if (timer.unref) timer.unref();
        resolve(server.address());
      });
    });
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    return new Promise((resolve) => {
      if (!server.listening) return resolve();
      server.close(() => resolve());
    });
  }

  return { server, config, checkAll, getStatus, getHistory, start, stop };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderPage(title) {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle} — ANICADE TECH</title>
<meta name="description" content="Live status of ANICADE TECH services in Zambia.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Orbitron:wght@500;700&family=Rajdhani:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root{--navy:#0B1C2D;--cyan:#00BFFF;--gold:#C6A85C;--text:#EAF4FB;--muted:#9DB8C9;--up:#2ECC71;--down:#FF5A5A;--unknown:#C6A85C}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:radial-gradient(1000px 600px at 80% -10%,rgba(0,191,255,.22),transparent 60%),radial-gradient(800px 500px at 0% 110%,rgba(198,168,92,.16),transparent 60%),var(--navy);color:var(--text);font-family:Rajdhani,"Segoe UI",system-ui,-apple-system,sans-serif;padding:32px 16px 48px}
  .wrap{max-width:880px;margin:0 auto}
  header{text-align:center;margin-bottom:24px}
  h1{font-family:Orbitron,Rajdhani,system-ui,sans-serif;letter-spacing:.14em;font-size:clamp(1.5rem,5vw,2.4rem);margin:0}
  h1 .accent{color:var(--cyan)} h1 .gold{color:var(--gold)}
  .sub{color:var(--muted);font-size:1.05rem;margin:6px 0 0}
  .glass{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:18px;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);box-shadow:0 18px 40px rgba(0,0,0,.35)}
  .overall{padding:18px 22px;display:flex;align-items:center;gap:14px;margin-bottom:18px;font-size:1.2rem;font-weight:600}
  .dot{width:16px;height:16px;border-radius:50%;flex:none;background:var(--unknown);box-shadow:0 0 14px currentColor}
  .dot.up{background:var(--up);color:var(--up)} .dot.down{background:var(--down);color:var(--down)} .dot.unknown{background:var(--unknown);color:var(--unknown)}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
  .card{padding:20px}
  .card h2{font-family:Orbitron,Rajdhani,system-ui,sans-serif;font-size:1rem;letter-spacing:.06em;margin:0 0 4px;display:flex;align-items:center;gap:10px}
  .card .dot{width:12px;height:12px}
  .desc{color:var(--muted);margin:0 0 12px}
  .meta{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;font-size:.98rem}
  .meta span{color:var(--muted)} .meta b{font-weight:600;text-align:right}
  .url{margin-top:14px;word-break:break-all} .url a{color:var(--cyan);text-decoration:none} .url a:hover{text-decoration:underline}
  .err{color:var(--down);margin-top:10px;word-break:break-word}
  footer{text-align:center;color:var(--muted);margin-top:28px}
  footer a{color:var(--gold);text-decoration:none}
  .updated{text-align:center;color:var(--muted);margin-top:14px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>ANICADE <span class="accent">STATUS</span></h1>
    <p class="sub">Live status of ANICADE TECH services &middot; Zambia</p>
  </header>
  <section class="glass overall"><span class="dot unknown" id="overall-dot"></span><span id="overall-text">Checking services&hellip;</span></section>
  <main class="grid" id="services" aria-live="polite"></main>
  <p class="updated" id="updated"></p>
  <footer>Powered by <a href="https://anicadetech.xyz">ANICADE TECH</a> &middot; Zambia &middot; API: <a href="/api/status">/api/status</a></footer>
</div>
<script>
  var overallLabels = { operational: 'All systems operational', degraded: 'Some services are down', unknown: 'Status unknown yet' };
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function fmtTime(iso){ if(!iso) return 'never'; var d=new Date(iso); return isNaN(d)?iso:d.toLocaleString(); }
  function render(data){
    var dot=document.getElementById('overall-dot');
    dot.className='dot '+(data.overall==='operational'?'up':data.overall==='degraded'?'down':'unknown');
    document.getElementById('overall-text').textContent=overallLabels[data.overall]||data.overall;
    document.getElementById('services').innerHTML=data.services.map(function(s){
      var cls=s.status==='up'?'up':s.status==='down'?'down':'unknown';
      return '<article class="glass card"><h2><span class="dot '+cls+'"></span>'+esc(s.name)+'</h2>'
        +(s.description?'<p class="desc">'+esc(s.description)+'</p>':'')
        +'<div class="meta">'
        +'<span>Status</span><b>'+esc(s.status)+'</b>'
        +'<span>Uptime</span><b>'+(s.uptimePercent==null?'—':s.uptimePercent+'%')+'</b>'
        +'<span>Response</span><b>'+(s.responseMs==null?'—':s.responseMs+' ms')+'</b>'
        +'<span>HTTP</span><b>'+(s.statusCode==null?'—':s.statusCode)+'</b>'
        +'<span>Checks</span><b>'+s.checks+'</b>'
        +'<span>Last checked</span><b>'+esc(fmtTime(s.lastCheckedAt))+'</b>'
        +'</div>'
        +(s.error?'<p class="err">'+esc(s.error)+'</p>':'')
        +'<p class="url"><a href="'+esc(s.url)+'" target="_blank" rel="noopener">'+esc(s.url)+'</a></p></article>';
    }).join('');
    document.getElementById('updated').textContent='Updated '+fmtTime(data.generatedAt)+' · refreshes automatically';
  }
  function load(){ fetch('/api/status').then(function(r){return r.json();}).then(render).catch(function(){ document.getElementById('overall-text').textContent='Could not load status'; }); }
  load(); setInterval(load, 30000);
</script>
</body>
</html>`;
}

if (require.main === module) {
  const app = createApp();
  const port = Number(process.env.PORT) || 3000;
  app.start(port).then((address) => {
    console.log(`[anicade-status] listening on http://localhost:${address.port}`);
    console.log(`[anicade-status] checking ${app.config.services.length} services every ${app.config.checkIntervalMs}ms`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => app.stop().then(() => process.exit(0)));
  }
}

module.exports = { createApp, loadConfig, uptimePercent, renderPage };
