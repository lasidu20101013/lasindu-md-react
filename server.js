// LASINDU MD REACT — website + API proxy + auto-react scheduler + optional Telegram bot.
// Zero dependencies: runs with plain Node.js 18+ (Railway, Termux, VPS).

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const wa = require('./wa');

const PORT = process.env.PORT || 3000;
const API_BASE = process.env.API_BASE || 'https://homely-worthy-autotote--sadewrashmika06.replit.app/api/react';
const TZ = process.env.TZ_NAME || 'Asia/Colombo';
const ADMIN_KEY = process.env.ADMIN_KEY || ''; // optional: protects auto-react endpoints
const TG_TOKEN = process.env.TG_BOT_TOKEN || '';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIN_GAP_MS = Number(process.env.MIN_GAP_MS || 1200); // spacing between upstream calls

// ---------- Persistent state ----------
let db = { jobs: [], history: [], stats: {}, users: [] };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) }; } catch { /* first run */ }
db.jobs.forEach(j => { j.watching = false; if (!j.owner) j.owner = 'admin'; });
if (!Array.isArray(db.users)) db.users = [];
if (!db.names || typeof db.names !== 'object') db.names = {}; // channel code -> channel name

// Find a channel's name: WhatsApp first, then the public channel page (og:title)
const nameLookups = new Map();
function channelName(code) {
  if (db.names[code]) return Promise.resolve(db.names[code]);
  if (nameLookups.has(code)) return nameLookups.get(code);
  const p = (async () => {
    let name = await wa.channelName(code).catch(() => null);
    if (!name) {
      try {
        const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 10000);
        const html = await fetch(`https://whatsapp.com/channel/${code}`, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0' } }).then(r => r.text()).finally(() => clearTimeout(t));
        const tag = (html.match(/<meta[^>]*og:title[^>]*>/i) || [])[0] || '';
        const m = tag.match(/content="([^"]*)"/i) || tag.match(/content='([^']*)'/i) || html.match(/<title>([^<]*)<\/title>/i);
        if (m) name = m[1].replace(/&amp;/g, '&').replace(/&#039;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/\s*[-|]\s*WhatsApp Channel\s*$/i, '').trim();
      } catch {}
    }
    if (name && !/^WhatsApp/i.test(name)) { db.names[code] = name.slice(0, 80); save(); }
    nameLookups.delete(code);
    return db.names[code] || null;
  })();
  nameLookups.set(code, p);
  return p;
}
const codeOf = link => (String(link).match(/channel\/([A-Za-z0-9]+)/) || [])[1];
// Fill names for existing jobs
setTimeout(() => db.jobs.forEach(j => channelName(j.code).catch(() => {})), 3000);
setInterval(() => db.jobs.forEach(j => { if (!db.names[j.code]) channelName(j.code).catch(() => {}); }), 10 * 60 * 1000);
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFile(DATA_FILE, JSON.stringify(db), () => {});
  }, 300);
}

// Calendar day in the configured time zone, e.g. "2026-11-29"
function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function bumpStats(ok) {
  const d = today();
  db.stats[d] = db.stats[d] || { ok: 0, fail: 0 };
  db.stats[d][ok ? 'ok' : 'fail']++;
  // keep last 30 days only
  const keys = Object.keys(db.stats).sort();
  while (keys.length > 30) delete db.stats[keys.shift()];
}
function addHistory(entry) {
  db.history.unshift({ ...entry, at: Date.now() });
  if (db.history.length > 300) db.history.length = 300;
  save();
}

// ---------- Link helpers ----------
// Accepts https://whatsapp.com/channel/<CODE>/<POSTID> (also www./chat. variants)
function parseLink(link) {
  const m = String(link || '').trim().match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)(?:\/(\d+))?/i);
  if (!m) return null;
  return { code: m[1], postId: m[2] ? Number(m[2]) : null };
}
const buildLink = (code, id) => `https://whatsapp.com/channel/${code}/${id}`;

// Split a string into individual emojis (keeps ZWJ sequences, flags, keycaps together)
const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
function splitEmojis(str) {
  return [...seg.segment(String(str || ''))].map(s => s.segment).filter(s => /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(s));
}

// ---------- Upstream call queue (avoids hammering the API) ----------
const RETRY_MS = Number(process.env.RETRY_MS || 180000); // first retry after 3 min, then backoff
const apiHealth = { down: false, since: null, checkedAt: 0, details: null, ms: 0, error: null };
let queue = Promise.resolve();
// Health check: if no react was sent for 10 min, test the API with a dummy post so the banner stays accurate
setInterval(() => {
  if (Date.now() - apiHealth.checkedAt > 10 * 60000) callUpstream('https://whatsapp.com/channel/0029Vb8jj2N8qIzwswSbxk1L/999999999', '👍').catch(() => {});
}, 60000);
setTimeout(() => { if (!apiHealth.checkedAt) callUpstream('https://whatsapp.com/channel/0029Vb8jj2N8qIzwswSbxk1L/999999999', '👍').catch(() => {}); }, 15000);
let lastCall = 0;
function callUpstream(link, emoji) {
  const run = async () => {
    const wait = Math.max(0, lastCall + MIN_GAP_MS - Date.now());
    if (wait) await new Promise(r => setTimeout(r, wait));
    lastCall = Date.now();
    const t0 = Date.now();
    const url = `${API_BASE}?link=${encodeURIComponent(link)}&emoji=${encodeURIComponent(emoji)}`;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      const text = await res.text();
      let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
      let failed = !res.ok || (body && typeof body === 'object' &&
        (body.success === false || body.status === false || body.status === 'error' || body.error));
      // The API says "Success" even when every react server failed – check the details
      let down = false;
      const d = body && typeof body === 'object' && body.details;
      if (d && typeof d === 'object') {
        const vals = Object.values(d).map(v => String(v).toLowerCase());
        if (vals.length && !vals.some(v => v === 'fulfilled' || v === 'success' || v === 'ok' || v === 'true')) {
          failed = true; down = true;
          body = { ...body, message: 'React API down (all servers rejected)' };
        }
      }
      apiHealth.down = down || !res.ok; apiHealth.checkedAt = Date.now(); apiHealth.ms = Date.now() - t0;
      apiHealth.details = (d && typeof d === 'object') ? d : null; apiHealth.error = res.ok ? null : 'HTTP ' + res.status;
      if (down && !apiHealth.since) apiHealth.since = Date.now();
      if (!down && !failed) apiHealth.since = null;
      return { ok: !failed, down, status: res.status, body };
    } catch (e) {
      const msg = e.name === 'AbortError' ? 'Timeout' : e.message;
      Object.assign(apiHealth, { down: true, checkedAt: Date.now(), ms: Date.now() - t0, error: msg, details: null });
      if (!apiHealth.since) apiHealth.since = Date.now();
      return { ok: false, down: true, status: 0, body: msg };
    } finally { clearTimeout(t); }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

async function reactOnce(link, emoji, source, owner = null) {
  const r = await callUpstream(link, emoji);
  bumpStats(r.ok);
  addHistory({ link, emoji, ok: r.ok, source, owner, msg: typeof r.body === 'string' ? r.body : (r.body.message || r.body.msg || '') });
  return r;
}

// ---------- Auto-react jobs ----------
// type "new":  watches the channel and reacts to every new post (post id + 1, + 2 ...)
// type "post": keeps reacting to one fixed post, spreading perDay reactions across each day
function pickEmojis(job) {
  if (job.mode === 'random') return [job.emojis[Math.floor(Math.random() * job.emojis.length)]];
  if (job.mode === 'rotate') { const e = job.emojis[job.rot % job.emojis.length]; job.rot++; return [e]; }
  return job.emojis.slice(); // "all": every selected emoji
}
function jobDayCount(job) {
  const d = today();
  if (job.day !== d) { job.day = d; job.todayCount = 0; }
  return job.todayCount;
}
function jobExpired(job) {
  return job.days > 0 && Date.now() >= job.createdAt + job.days * 86400000;
}
const running = new Set();
const watchedJobs = new Set();
const postLocks = new Set();
const pending = new Map(); // job.id -> Set of real post ids waiting to be reacted

// React to the given real post ids only (ids come from WhatsApp, never guessed)
async function onNewPost(job, ids) {
  if (job.type !== 'new' || job.status !== 'active') return;
  const q = pending.get(job.id) || new Set();
  for (const id of [].concat(ids)) if (id > job.postId) q.add(id);
  pending.set(job.id, q);
  if (postLocks.has(job.id)) return; // already working; queued ids will be picked up
  postLocks.add(job.id);
  try {
    while (q.size && job.status === 'active') {
      const id = Math.min(...q); q.delete(id);
      if (id <= job.postId) continue;
      job.postId = id; save(); // move forward first so the same post is never handled twice
      jobDayCount(job);
      let any = false;
      for (const e of pickEmojis(job)) {
        if (job.perDay > 0 && job.todayCount >= job.perDay) break;
        const r = await reactOnce(buildLink(job.code, id), e, 'auto', job.owner);
        if (r.ok) { job.todayCount++; job.total++; any = true; } else job.fails++;
      }
      if (any) { job.posts++; notifyJob(job, `reacted to new post #${id}`); }
      else queueRetry(job, id); // API down – try this post again later
      console.log('[auto] job', job.id, any ? 'reacted post' : 'failed post', id);
      save();
    }
  } finally { postLocks.delete(job.id); }
}
// ---- Retry posts that failed because the React API was down ----
function queueRetry(job, id) {
  job.retryPosts = (job.retryPosts || []).filter(r => r.id !== id);
  job.retryPosts.push({ id, tries: 0, next: Date.now() + RETRY_MS });
  if (job.retryPosts.length > 20) job.retryPosts.shift();
}
async function runRetries(job) {
  const due = (job.retryPosts || []).filter(r => r.next <= Date.now());
  if (!due.length || postLocks.has(job.id)) return;
  postLocks.add(job.id);
  try {
    for (const r of due) {
      let any = false;
      for (const e of pickEmojis(job)) {
        if (job.perDay > 0 && jobDayCount(job) >= job.perDay) break;
        const res = await reactOnce(buildLink(job.code, r.id), e, 'auto', job.owner);
        if (res.ok) { job.todayCount++; job.total++; any = true; } else { job.fails++; if (res.down) break; }
      }
      if (any) { job.posts++; job.retryPosts = job.retryPosts.filter(x => x !== r); console.log('[auto] retry ok', job.id, r.id); }
      else if (++r.tries >= 8) job.retryPosts = job.retryPosts.filter(x => x !== r); // give up after ~6 hours
      else r.next = Date.now() + Math.min(20 * RETRY_MS, RETRY_MS * 2 ** r.tries);
      save();
    }
  } finally { postLocks.delete(job.id); }
  onNewPost(job, []).catch(() => {});
}

// React to the latest N OLD posts once, when the job starts (optional "backfill")
async function runBackfill(job) {
  job.backfillDone = true; save();
  let ids = await wa.recentPostIds(job.code, job.jid, Math.max(10, job.backfill));
  if (ids.length) {
    if (!job.postId) job.postId = ids[ids.length - 1];
    ids = ids.filter(i => i <= job.postId).slice(-job.backfill);
  } else if (job.postId) {
    ids = []; for (let i = Math.max(1, job.postId - job.backfill + 1); i <= job.postId; i++) ids.push(i);
  }
  if (!ids.length) return;
  console.log('[auto] backfill', job.id, ids.join(','));
  postLocks.add(job.id);
  try {
    for (const id of ids.reverse()) { // newest old post first
      if (job.status !== 'active') break;
      jobDayCount(job);
      let any = false;
      for (const e of pickEmojis(job)) {
        if (job.perDay > 0 && job.todayCount >= job.perDay) break;
        const r = await reactOnce(buildLink(job.code, id), e, 'auto', job.owner);
        if (r.ok) { job.todayCount++; job.total++; any = true; } else job.fails++;
      }
      if (any) job.posts++;
      save();
    }
  } finally { postLocks.delete(job.id); }
  onNewPost(job, []).catch(() => {}); // handle any new posts that arrived meanwhile
}

wa.onPost((jid, id) => {
  db.jobs.filter(j => j.type === 'new' && j.status === 'active' && j.jid === jid)
    .forEach(j => { if (!jobExpired(j)) { if (!j.postId) { j.postId = id - 1; } onNewPost(j, [id]).catch(() => {}); } });
});

async function tickJob(job) {
  if (running.has(job.id) || job.status !== 'active') return;
  if (jobExpired(job)) { job.status = 'finished'; save(); notifyJob(job, 'finished (days completed)'); return; }
  if (job.perDay > 0 && jobDayCount(job) >= job.perDay) return; // daily limit reached, wait for tomorrow
  running.add(job.id);
  try {
    jobDayCount(job);
    if (job.type === 'post') {
      // spread perDay reactions evenly through the day
      const gap = job.perDay > 0 ? Math.floor(86400000 / job.perDay) : job.interval * 1000;
      if (Date.now() - (job.lastRunAt || 0) < gap) return;
      job.lastRunAt = Date.now();
      for (const e of pickEmojis(job)) {
        if (job.perDay > 0 && job.todayCount >= job.perDay) break;
        const r = await reactOnce(buildLink(job.code, job.postId), e, 'auto', job.owner);
        if (r.ok) { job.todayCount++; job.total++; } else job.fails++;
      }
    } else {
      // New-post detection is driven by WhatsApp (see onNewPost). Here we only make sure the
      // channel is watched and, as a fallback, ask WhatsApp for the latest post id.
      if (!wa.ready()) return;
      if (!watchedJobs.has(job.id)) {
        if (job.retryAt && Date.now() < job.retryAt) return;
        try {
          job.jid = await wa.watch(job.code); watchedJobs.add(job.id); job.lastError = null; job.watching = true;
          console.log('[auto] watching', job.code, job.jid);
        } catch (e) { job.lastError = e.message; job.retryAt = Date.now() + 30000; console.log('[auto] watch failed', e.message); save(); return; }
      }
      if (job.retryPosts?.length) runRetries(job).catch(() => {});
      if (job.backfill && !job.backfillDone) { runBackfill(job).catch(e => console.log('[auto] backfill error', e.message)); return; }
      if (Date.now() - (job.lastRunAt || 0) < job.interval * 1000) return;
      job.lastRunAt = Date.now();
      const ids = await wa.recentPostIds(job.code, job.jid);
      if (ids.length) {
        if (!job.postId) { job.postId = ids[ids.length - 1]; save(); return; } // baseline: don't react to old posts
        const fresh = ids.filter(i => i > job.postId);
        if (fresh.length) { running.delete(job.id); onNewPost(job, fresh).catch(() => {}); }
        return;
      }
    }
    save();
  } finally { running.delete(job.id); }
}
setInterval(() => db.jobs.forEach(j => tickJob(j).catch(() => {})), 5000);

async function createJob(o, who = { id: 'admin', admin: true }) {
  if (!who.admin) {
    const u = db.users.find(x => x.key === who.id);
    const mine = db.jobs.filter(j => j.owner === who.id && j.status !== 'finished').length;
    if (u && u.maxJobs > 0 && mine >= u.maxJobs) throw new Error(`Job limit reached (${u.maxJobs}). Delete a job first.`);
  }
  const p = parseLink(o.link);
  if (!p) throw new Error('Invalid channel link');
  const emojis = Array.isArray(o.emojis) ? o.emojis.filter(Boolean) : splitEmojis(o.emojis);
  if (!emojis.length) throw new Error('Select at least one emoji');
  const type = o.type === 'post' ? 'post' : 'new';
  if (!p.postId && type === 'post') throw new Error('Post link must end with the post id, e.g. /554');
  const job = {
    id: Math.random().toString(36).slice(2, 10),
    type, code: p.code, postId: p.postId || 0, emojis,
    mode: ['all', 'rotate', 'random'].includes(o.mode) ? o.mode : 'all',
    days: Math.max(0, Math.min(365, Number(o.days) || 0)),          // 0 = unlimited
    perDay: Math.max(0, Math.min(100000, Number(o.perDay) || 0)),   // 0 = no daily limit
    interval: Math.max(30, Math.min(3600, Number(o.interval) || 60)),
    createdAt: Date.now(), status: 'active', day: today(), todayCount: 0,
    total: 0, posts: 0, fails: 0, rot: 0, lastRunAt: 0, backfill: Math.max(0, Math.min(50, Number(o.backfill) || 0)), backfillDone: false, tgChat: o.tgChat || null, owner: who.id,
  };
  if (type === 'new' && !wa.ready()) throw new Error('Link WhatsApp first (Auto tab → WhatsApp link)');
  db.jobs.unshift(job); save();
  setTimeout(() => tickJob(job).catch(() => {}), 100); // start watching right away
  channelName(job.code).catch(() => {});
  return job;
}

// ---------- HTTP server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(r => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
}
// Who is calling? Owner (ADMIN_KEY) or a friend with a personal key
function whoIs(req) {
  const k = String(req.headers['x-key'] || req.headers['x-admin-key'] || '').trim();
  if (!ADMIN_KEY) return { id: 'admin', admin: true, name: 'Owner' }; // no key set: single-user mode
  if (k && k === ADMIN_KEY) return { id: 'admin', admin: true, name: 'Owner' };
  const u = k && db.users.find(x => x.key === k);
  if (u && !u.disabled) return { id: u.key, admin: false, name: u.name };
  return null;
}
const authed = req => !!whoIs(req)?.admin;
const newKey = () => 'LMD-' + Array.from({ length: 8 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.random() * 32 | 0]).join('');

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' }); return res.end(); }

  try {
    // Single reaction (one emoji) — the frontend calls this once per selected emoji
    if (p === '/api/react') {
      const q = req.method === 'POST' ? await readBody(req) : Object.fromEntries(u.searchParams);
      const parsed = parseLink(q.link);
      if (!parsed || !parsed.postId) return send(res, 400, { ok: false, error: 'Invalid post link. Example: https://whatsapp.com/channel/XXXX/554' });
      const emoji = splitEmojis(q.emoji)[0];
      if (!emoji) return send(res, 400, { ok: false, error: 'Missing emoji' });
      const r = await reactOnce(buildLink(parsed.code, parsed.postId), emoji, 'manual');
      channelName(parsed.code).catch(() => {});
      return send(res, r.ok ? 200 : 502, { ok: r.ok, emoji, upstream: r.body, error: r.down ? 'React API down (all servers rejected)' : undefined });
    }
    if (p === '/api/stats') {
      const d = today();
      return send(res, 200, { api: apiHealth, today: db.stats[d] || { ok: 0, fail: 0 }, days: db.stats, activeJobs: db.jobs.filter(j => j.status === 'active').length, date: d });
    }
    if (p === '/api/health/check' && req.method === 'POST') {
      // "Check now": test the React API with a post that does not exist (no real reaction is sent)
      if (Date.now() - apiHealth.checkedAt > 20000) await callUpstream('https://whatsapp.com/channel/0029Vb8jj2N8qIzwswSbxk1L/999999999', '👍');
      return send(res, 200, apiHealth);
    }
    if (p === '/api/history') {
      const who = whoIs(req);
      const list = who?.admin ? db.history : db.history.filter(h => h.source === 'manual' || (who && h.owner === who.id));
      return send(res, 200, list.slice(0, 100).map(h => ({ ...h, owner: undefined, channel: db.names[codeOf(h.link)] || null })));
    }
    if (p === '/api/history/clear' && req.method === 'POST') {
      if (!authed(req)) return send(res, 401, { ok: false, error: 'Owner only' });
      db.history = []; save(); return send(res, 200, { ok: true });
    }
    if (p === '/api/me') {
      const who = whoIs(req);
      if (!who) return send(res, 401, { ok: false, error: 'Invalid key' });
      const u = db.users.find(x => x.key === who.id);
      return send(res, 200, { ok: true, ...who, maxJobs: u ? u.maxJobs : 0, open: !ADMIN_KEY });
    }
    // ----- Owner: manage friends' keys -----
    if (p.startsWith('/api/users')) {
      if (!authed(req)) return send(res, 401, { ok: false, error: 'Owner only' });
      const key = decodeURIComponent(p.split('/')[3] || '');
      if (req.method === 'GET') return send(res, 200, db.users.map(u => ({ ...u, jobs: db.jobs.filter(j => j.owner === u.key && j.status !== 'finished').length })));
      if (req.method === 'POST' && !key) {
        const b = await readBody(req);
        const name = String(b.name || '').trim().slice(0, 30);
        if (!name) return send(res, 400, { ok: false, error: 'Enter a name' });
        const u = { key: newKey(), name, maxJobs: Math.max(0, Math.min(100, Number(b.maxJobs) || 0)), disabled: false, createdAt: Date.now() };
        db.users.unshift(u); save(); return send(res, 200, { ok: true, user: u });
      }
      const u = db.users.find(x => x.key === key);
      if (!u) return send(res, 404, { ok: false, error: 'User not found' });
      if (req.method === 'DELETE') {
        db.users = db.users.filter(x => x.key !== key);
        db.jobs = db.jobs.filter(j => j.owner !== key); save();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && p.endsWith('/toggle')) {
        u.disabled = !u.disabled;
        db.jobs.forEach(j => { if (j.owner === key && j.status !== 'finished') j.status = u.disabled ? 'paused' : 'active'; });
        save(); return send(res, 200, { ok: true, user: u });
      }
      return send(res, 404, { ok: false });
    }

    if (p.startsWith('/api/auto')) {
      const who = whoIs(req);
      if (!who) return send(res, 401, { ok: false, error: 'Login with your access key first' });
      const id = p.split('/')[3];
      const names = Object.fromEntries(db.users.map(u => [u.key, u.name]));
      if (req.method === 'GET') return send(res, 200, db.jobs.filter(j => who.admin || j.owner === who.id)
        .map(j => ({ ...j, channel: db.names[j.code] || null, todayCount: jobDayCount(j), ownerName: j.owner === 'admin' ? 'Owner' : (names[j.owner] || 'deleted'), owner: undefined, tgChat: undefined })));
      if (req.method === 'POST' && !id) {
        try { return send(res, 200, { ok: true, job: await createJob(await readBody(req), who) }); }
        catch (e) { return send(res, 400, { ok: false, error: e.message }); }
      }
      const job = db.jobs.find(j => j.id === id && (who.admin || j.owner === who.id));
      if (!job) return send(res, 404, { ok: false, error: 'Job not found' });
      if (req.method === 'DELETE') { db.jobs = db.jobs.filter(j => j.id !== id); save(); return send(res, 200, { ok: true }); }
      if (req.method === 'POST' && p.endsWith('/toggle')) {
        if (job.status === 'finished') return send(res, 400, { ok: false, error: 'Job already finished' });
        job.status = job.status === 'active' ? 'paused' : 'active'; save();
        return send(res, 200, { ok: true, job });
      }
      return send(res, 404, { ok: false });
    }
    if (p === '/api/wa/status') { const a = authed(req); return send(res, 200, { ...wa.state, number: a ? wa.state.number : null, pairCode: a ? wa.state.pairCode : null, available: wa.available() }); }
    if (p === '/api/wa/pair' && req.method === 'POST') {
      if (!authed(req)) return send(res, 401, { ok: false, error: 'Owner only' });
      try { const code = await wa.pair((await readBody(req)).number); return send(res, 200, { ok: true, code }); }
      catch (e) { return send(res, 400, { ok: false, error: e.message }); }
    }
    if (p === '/api/wa/logout' && req.method === 'POST') {
      if (!authed(req)) return send(res, 401, { ok: false, error: 'Owner only' });
      await wa.logout(); watchedJobs.clear(); return send(res, 200, { ok: true });
    }
    if (p === '/health') return send(res, 200, { ok: true });

    // Static files
    let file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { ok: false });
    fs.readFile(file, (err, data) => {
      if (err) {
        return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, d2) => { res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(d2); });
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': p.endsWith('.js') ? 'public, max-age=3600' : 'no-cache' });
      res.end(data);
    });
  } catch (e) {
    send(res, 500, { ok: false, error: e.message });
  }
});
server.listen(PORT, () => console.log(`LASINDU MD REACT running on :${PORT}`));

// ---------- Optional Telegram bot (set TG_BOT_TOKEN) ----------
async function tg(method, body) {
  if (!TG_TOKEN) return null;
  try {
    const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json();
  } catch { return null; }
}
function notifyJob(job, text) {
  if (job.tgChat) tg('sendMessage', { chat_id: job.tgChat, text: `🤖 Auto job ${job.id}: ${text}` });
}
const TG_HELP = `⚡ LASINDU MD REACT

/react <post link> <emojis>
  e.g. /react https://whatsapp.com/channel/XXX/554 😂🔥❤️

/auto <channel link with last post id> <emojis> [days] [perDay]
  reacts to every new post. days 0 = unlimited

/daily <post link> <emojis> <perDay> [days]
  reacts to one post perDay times each day

/jobs  – list your jobs
/stop <jobId>  – delete a job
/stats – today's numbers`;

async function handleTg(msg) {
  const chat = msg.chat.id;
  const text = (msg.text || '').trim();
  const [cmd, ...args] = text.split(/\s+/);
  const reply = t => tg('sendMessage', { chat_id: chat, text: t, disable_web_page_preview: true });
  const c = cmd.split('@')[0].toLowerCase();
  try {
    if (c === '/start' || c === '/help') return reply(TG_HELP);
    if (c === '/react') {
      const link = args[0]; const emojis = splitEmojis(args.slice(1).join(''));
      const p = parseLink(link);
      if (!p || !p.postId || !emojis.length) return reply('Usage: /react <post link> <emojis>');
      reply(`⏳ Sending ${emojis.length} reaction(s)...`);
      let ok = 0;
      for (const e of emojis) if ((await reactOnce(buildLink(p.code, p.postId), e, 'telegram')).ok) ok++;
      return reply(`✅ Done: ${ok}/${emojis.length} succeeded`);
    }
    if (c === '/auto') {
      const nums = args.filter(a => /^\d+$/.test(a));
      const job = await createJob({ type: 'new', link: args[0], emojis: args.slice(1).filter(a => !/^\d+$/.test(a)).join(''), days: nums[0] || 0, perDay: nums[1] || 0, tgChat: chat });
      return reply(`✅ Auto react started (id ${job.id}) from post #${job.postId}\nDays: ${job.days || '∞'} | Per day: ${job.perDay || '∞'}`);
    }
    if (c === '/daily') {
      const nums = args.filter(a => /^\d+$/.test(a));
      const job = await createJob({ type: 'post', link: args[0], emojis: args.slice(1).filter(a => !/^\d+$/.test(a)).join(''), perDay: nums[0] || 10, days: nums[1] || 0, mode: 'rotate', tgChat: chat });
      return reply(`✅ Daily react started (id ${job.id}) on post #${job.postId}\n${job.perDay}/day for ${job.days || '∞'} days`);
    }
    if (c === '/jobs') {
      const mine = db.jobs.filter(j => j.tgChat === chat);
      return reply(mine.length ? mine.map(j => `${j.id} • ${j.type} • ${j.status} • today ${jobDayCount(j)}/${j.perDay || '∞'} • total ${j.total} • ${j.emojis.join('')}`).join('\n') : 'No jobs.');
    }
    if (c === '/stop' || c === '/stopauto') {
      const before = db.jobs.length;
      db.jobs = db.jobs.filter(j => !(j.tgChat === chat && (j.id === args[0] || !args[0])));
      save(); return reply(`🛑 Stopped ${before - db.jobs.length} job(s)`);
    }
    if (c === '/stats') { const s = db.stats[today()] || { ok: 0, fail: 0 }; return reply(`📊 Today: ✅ ${s.ok}  ❌ ${s.fail}`); }
  } catch (e) { return reply('❌ ' + e.message); }
}
(async function poll() {
  if (!TG_TOKEN) return;
  let offset = 0;
  console.log('Telegram bot polling...');
  for (;;) {
    const r = await tg('getUpdates', { offset, timeout: 50 });
    if (r && r.ok) for (const up of r.result) { offset = up.update_id + 1; if (up.message) handleTg(up.message).catch(() => {}); }
    else await new Promise(s => setTimeout(s, 3000));
  }
})();
