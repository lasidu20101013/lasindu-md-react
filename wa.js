// WhatsApp connection (Baileys) used only to DETECT new channel posts.
// Reactions are still sent through the React API.

const fs = require('fs');
const path = require('path');

let B = null;
try { B = require('@whiskeysockets/baileys'); } catch { console.log('[wa] Baileys not installed – new-post detection disabled'); }
let pino = null;
try { pino = require('pino'); } catch {}

const AUTH_DIR = process.env.AUTH_DIR || path.join(__dirname, 'auth');
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Never let a WhatsApp query hang forever
const withTimeout = (p, ms, what) => Promise.race([Promise.resolve(p), new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out')), ms))]);

const state = { status: 'disconnected', number: null, pairCode: null, error: null };
let sock = null;
let starting = false;
const listeners = new Set();       // fn(jid, serverId)
const jidCache = new Map();        // invite code -> newsletter jid
const nameCache = new Map();       // invite code -> channel name

function onPost(fn) { listeners.add(fn); }
function emit(jid, id) { listeners.forEach(fn => { try { fn(jid, id); } catch (e) { console.log('[wa] listener error', e.message); } }); }

// Different Baileys versions expose the post (server) id in different places
function serverIdOf(msg) {
  const c = [msg?.newsletterServerId, msg?.key?.server_id, msg?.key?.serverId, msg?.server_id, msg?.serverId];
  for (const v of c) { const n = Number(v); if (Number.isFinite(n) && n > 0) return n; }
  return 0;
}

function registered() {
  try { return JSON.parse(fs.readFileSync(path.join(AUTH_DIR, 'creds.json'), 'utf8')).registered === true; } catch { return false; }
}

async function start(pairNumber) {
  if (!B) throw new Error('Baileys is not installed on the server');
  if (starting) return;
  starting = true;
  try {
    const makeWASocket = B.default || B.makeWASocket;
    const { useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestBaileysVersion } = B;
    const { state: auth, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    let version;
    try { version = (await fetchLatestBaileysVersion()).version; } catch {}
    state.status = 'connecting'; state.error = null;

    sock = makeWASocket({
      auth, version,
      printQRInTerminal: false,
      browser: Browsers ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04'],
      logger: pino ? pino({ level: 'silent' }) : undefined,
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });
    const me = sock;
    me.ev.on('creds.update', saveCreds);

    let qrSeen = false;
    me.ev.on('connection.update', async u => {
      if (me !== sock) return;
      if (u.qr) qrSeen = true;
      if (u.connection === 'open') {
        state.status = 'connected'; state.pairCode = null;
        state.number = (me.user?.id || '').split(':')[0].split('@')[0];
        console.log('[wa] connected as', state.number);
        resubscribeAll();
      }
      if (u.connection === 'close') {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        console.log('[wa] closed', code);
        if (code === DisconnectReason.loggedOut) {
          state.status = 'disconnected'; state.number = null;
          fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        } else if (registered()) {
          state.status = 'reconnecting';
          setTimeout(() => start().catch(e => (state.error = e.message)), 3000);
        } else if (state.status !== 'pairing') {
          state.status = 'disconnected';
        }
      }
    });

    me.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        const jid = m.key?.remoteJid || '';
        if (!jid.endsWith('@newsletter')) continue;
        const id = serverIdOf(m);
        if (id) emit(jid, id);
      }
    });

    if (pairNumber && !auth.creds.registered) {
      state.status = 'pairing';
      for (let i = 0; i < 20 && !qrSeen; i++) await sleep(500); // socket ready for pairing
      const code = await me.requestPairingCode(pairNumber);
      state.pairCode = code?.match(/.{1,4}/g)?.join('-') || code;
      state.number = pairNumber;
      return state.pairCode;
    }
  } finally { starting = false; }
}

async function pair(number) {
  number = String(number || '').replace(/\D/g, '');
  if (number.length < 8) throw new Error('Enter number with country code, e.g. 94712345678');
  if (state.status === 'connected') throw new Error('Already connected. Logout first.');
  try { sock?.end?.(); } catch {}
  sock = null;
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  return start(number);
}

async function logout() {
  try { await sock?.logout?.(); } catch {}
  try { sock?.end?.(); } catch {}
  sock = null;
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  Object.assign(state, { status: 'disconnected', number: null, pairCode: null });
}

// ---- Channel helpers ----
const ready = () => state.status === 'connected' && sock;

async function resolveChannel(code) {
  if (jidCache.has(code)) return jidCache.get(code);
  if (!ready()) throw new Error('WhatsApp is not linked. Link it in the Auto tab first.');
  let meta = null, err = null;
  try { meta = await withTimeout(sock.newsletterMetadata('invite', code), 20000, 'Channel lookup'); } catch (e) { err = e; }
  if (!meta && /^\d+$/.test(code)) meta = { id: code + '@newsletter' };
  if (!meta && err) throw err;
  const jid = meta?.id || meta?.jid;
  if (!jid) throw new Error('Channel not found');
  jidCache.set(code, jid);
  const nm = meta?.name || meta?.thread_metadata?.name?.text || meta?.threadMetadata?.name?.text;
  if (nm) nameCache.set(code, String(nm));
  return jid;
}

const watched = new Map(); // jid -> code
async function watch(code) {
  const jid = await resolveChannel(code);
  watched.set(jid, code);
  try { await withTimeout(sock.newsletterFollow?.(jid), 15000, 'follow'); } catch {}           // already following is fine
  try { await withTimeout(sock.subscribeNewsletterUpdates?.(jid), 15000, 'subscribe'); } catch {}
  return jid;
}
function resubscribeAll() {
  for (const [jid] of watched) {
    sock.subscribeNewsletterUpdates?.(jid).catch?.(() => {});
  }
}
setInterval(() => { if (ready()) resubscribeAll(); }, 10 * 60 * 1000); // live subscriptions expire

// Fallback: ask WhatsApp for the latest posts and return their real post ids (sorted)
async function recentPostIds(code, jid, count = 10) {
  if (!ready() || typeof sock.newsletterFetchMessages !== 'function') return [];
  let res = null;
  try { res = await withTimeout(sock.newsletterFetchMessages('invite', code, count), 15000, 'fetch'); } catch {}
  if (!res) { try { res = await withTimeout(sock.newsletterFetchMessages('jid', jid, count), 15000, 'fetch'); } catch {} }
  const ids = new Set();
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    for (const k of ['server_id', 'serverId', 'newsletterServerId']) { const n = Number(o[k] ?? o.attrs?.[k]); if (n > 0) ids.add(n); }
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v);
  };
  walk(res);
  return [...ids].sort((x, y) => x - y);
}

// Auto-start if a session already exists
if (B && registered()) start().catch(e => { state.error = e.message; console.log('[wa] start error', e.message); });

// Channel name from WhatsApp (null if unknown)
async function channelName(code) {
  if (nameCache.has(code)) return nameCache.get(code);
  if (!ready()) return null;
  try { await resolveChannel(code); } catch {}
  return nameCache.get(code) || null;
}

module.exports = { channelName, state, pair, logout, watch, onPost, recentPostIds, ready, available: () => !!B };
