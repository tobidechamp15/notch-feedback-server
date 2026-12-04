// Notch feedback server: collects the responses people send from the notch.
// No dependencies, just Node 18+.  Run:  ADMIN_TOKEN=pick-a-secret node server.js
//
//   POST /api/feedback        { rating: 1-5, message, version, os, arch, clientId }  (from the app)
//   GET  /?token=SECRET       responses page with averages
//   GET  /api/feedback?token= all responses as JSON
//   GET  /api/feedback.csv?token=  all responses as CSV
//   GET  /health
//
// Storage: with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set, responses go to the `feedback`
// table in Supabase (see supabase.sql). Without them they're appended to data/feedback.jsonl,
// which is fine locally but is wiped on Render's free plan.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8787;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'feedback.jsonl');
const MAX_BODY = 8 * 1024;
const MAX_MESSAGE = 2000;

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const useSupabase = !!(SUPABASE_URL && SUPABASE_KEY);

if (!useSupabase) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!ADMIN_TOKEN) console.warn('ADMIN_TOKEN is not set: the responses page is turned off until you set it.');
console.log(useSupabase ? 'Saving responses to Supabase.' : `Saving responses to ${FILE}.`);

// ---- storage ----
// Supabase column names <-> the names used here.
const toRow = (e) => ({ id: e.id, at: e.at, sent_at: e.sentAt, rating: e.rating, message: e.message, version: e.version, os: e.os, arch: e.arch, client_id: e.clientId });
const fromRow = (r) => ({ id: r.id, at: r.at, sentAt: r.sent_at, rating: r.rating, message: r.message, version: r.version, os: r.os, arch: r.arch, clientId: r.client_id });

async function supabase(pathAndQuery, init = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    ...init,
    // Older projects use a service_role JWT (also sent as a Bearer token); newer ones a secret key (sb_secret_...),
    // which goes in the apikey header only.
    headers: {
      apikey: SUPABASE_KEY,
      ...(SUPABASE_KEY.startsWith('eyJ') ? { Authorization: `Bearer ${SUPABASE_KEY}` } : {}),
      'Content-Type': 'application/json',
      ...init.headers,
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

async function readAll() {
  if (useSupabase) {
    const all = [];
    for (let offset = 0; ; offset += 1000) {
      const rows = await (await supabase(`feedback?select=*&order=at.asc&limit=1000&offset=${offset}`)).json();
      all.push(...rows.map(fromRow));
      if (rows.length < 1000) return all;
    }
  }
  try {
    return fs
      .readFileSync(FILE, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try { return JSON.parse(l); } catch { return null; }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}
async function append(entry) {
  if (useSupabase) await supabase('feedback', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(toRow(entry)) });
  else fs.appendFileSync(FILE, JSON.stringify(entry) + '\n');
}

// ---- helpers ----
const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, {
    'Content-Type': type,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function authorised(url) {
  const t = url.searchParams.get('token') || '';
  if (!ADMIN_TOKEN || t.length !== ADMIN_TOKEN.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(ADMIN_TOKEN));
}

// At most 10 responses a minute from one address.
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 10;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---- pages ----
function summary(all) {
  const rated = all.filter((f) => f.rating);
  const avg = rated.length ? rated.reduce((s, f) => s + f.rating, 0) / rated.length : 0;
  const counts = [1, 2, 3, 4, 5].map((n) => rated.filter((f) => f.rating === n).length);
  return { total: all.length, average: Math.round(avg * 10) / 10, counts };
}

function page(all, token) {
  const s = summary(all);
  const max = Math.max(1, ...s.counts);
  const faces = ['', '😞', '🙁', '😐', '🙂', '😍'];
  const rows = all
    .slice()
    .reverse()
    .map(
      (f) => `<tr><td class="when">${esc(new Date(f.at).toLocaleString())}</td><td class="rate">${f.rating ? faces[f.rating] + ' ' + f.rating : '–'}</td>
      <td>${esc(f.message) || '<span class="muted">(no comment)</span>'}</td><td class="muted">${esc(f.version)} · ${esc(f.os)} · ${esc(f.arch)}</td></tr>`
    )
    .join('');
  const bars = s.counts
    .map((c, i) => `<div class="bar"><span>${i + 1}</span><i style="width:${(c / max) * 100}%"></i><b>${c}</b></div>`)
    .reverse()
    .join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notch feedback</title><style>
body{font:14px/1.45 -apple-system,system-ui,sans-serif;margin:0;background:#faf7f2;color:#2a2622}
main{max-width:960px;margin:0 auto;padding:32px 20px}
h1{font-size:22px;margin:0 0 4px}.muted{color:#8a8178}
.top{display:flex;gap:32px;align-items:flex-start;margin:24px 0 28px;flex-wrap:wrap}
.big{font-size:40px;font-weight:700;line-height:1}.bars{flex:1;min-width:240px}
.bar{display:flex;align-items:center;gap:8px;margin:3px 0}.bar span{width:12px;color:#8a8178}
.bar i{display:block;height:10px;background:#f59e0b;border-radius:5px;min-width:2px}.bar b{font-weight:500;color:#8a8178}
table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 1px 2px rgba(0,0,0,.06)}
td{padding:10px 12px;border-top:1px solid #f0ebe3;vertical-align:top}.when{white-space:nowrap;color:#8a8178}.rate{white-space:nowrap}
a{color:#b45309}</style></head><body><main>
<h1>Notch feedback</h1><div class="muted">${s.total} responses · <a href="/api/feedback.csv?token=${encodeURIComponent(token)}">Download CSV</a></div>
<div class="top"><div><div class="big">${s.average || '–'}</div><div class="muted">average out of 5</div></div><div class="bars">${bars}</div></div>
<table><tbody>${rows || '<tr><td class="muted">No responses yet.</td></tr>'}</tbody></table></main></body></html>`;
}

function csv(all) {
  // Quote every cell, and stop spreadsheet apps treating text like "=SUM(...)" as a formula.
  const cell = (v) => `"${String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replace(/"/g, '""')}"`;
  const head = ['at', 'rating', 'message', 'version', 'os', 'arch', 'clientId'];
  return [head.join(','), ...all.map((f) => head.map((k) => cell(f[k])).join(','))].join('\n');
}

// ---- server ----
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (url.pathname === '/health') return send(res, 200, { ok: true });

  if (url.pathname === '/api/feedback' && req.method === 'POST') {
    const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() || req.socket.remoteAddress;
    if (limited(ip)) return send(res, 429, { error: 'Too many responses, try again in a minute.' });
    let data;
    try {
      data = JSON.parse(await readBody(req));
    } catch {
      return send(res, 400, { error: 'Send JSON, under 8 KB.' });
    }
    const rating = Number.isInteger(data.rating) && data.rating >= 1 && data.rating <= 5 ? data.rating : null;
    const message = clip(data.message, MAX_MESSAGE);
    if (!rating && !message) return send(res, 400, { error: 'Add a rating or a message.' });
    const entry = {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      sentAt: clip(data.sentAt, 40) || null, // when it was written, if it waited offline
      rating,
      message,
      version: clip(data.version, 20),
      os: clip(data.os, 40),
      arch: clip(data.arch, 10),
      clientId: clip(data.clientId, 40), // random id made by the app, not tied to a person
    };
    try {
      await append(entry);
    } catch (err) {
      console.error('Could not save a response:', err.message);
      return send(res, 503, { error: 'Could not save right now, try again later.' });
    }
    return send(res, 201, { ok: true, id: entry.id });
  }

  if (req.method === 'GET' && ['/', '/api/feedback', '/api/feedback.csv'].includes(url.pathname)) {
    if (!authorised(url)) return send(res, 401, url.pathname === '/' ? 'Add ?token=YOUR_ADMIN_TOKEN to the address.' : { error: 'unauthorised' }, url.pathname === '/' ? 'text/plain; charset=utf-8' : undefined);
    let all;
    try {
      all = await readAll();
    } catch (err) {
      console.error('Could not read responses:', err.message);
      return send(res, 503, { error: 'Could not read responses right now.' });
    }
    if (url.pathname === '/') return send(res, 200, page(all, url.searchParams.get('token')), 'text/html; charset=utf-8');
    if (url.pathname === '/api/feedback') return send(res, 200, { summary: summary(all), responses: all });
    return send(res, 200, csv(all), 'text/csv; charset=utf-8');
  }

  send(res, 404, { error: 'not found' });
});

server.listen(PORT, () => console.log(`Notch feedback server on http://localhost:${PORT}`));
