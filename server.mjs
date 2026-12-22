// Runs Firstring.
//   /app/                        the dashboard: calls, bookings, settings and a practice call
//   /voice/incoming              where Twilio sends your calls (your number's "A call comes in")
//   /voice/status                where Twilio says a call has ended (the "Call status changes" URL)
//   /calendar/<link>.ics         your bookings as a calendar, for your phone or job software
//   /twilio/sms                  texts to your Twilio number (noted in Logs)
// Settings:
//   PORT, HOST                   where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   FIRSTRING_PASSWORD           the dashboard password (needed when not on your own computer)
//   FIRSTRING_SECRET             encrypts your Twilio token and Claude key, and signs sign-ins. Keep it safe.
//   FIRSTRING_PUBLIC_URL         the https address of this server, for Twilio
//   FIRSTRING_DATA_DIR           where everything is kept (default ./data)
//   FIRSTRING_TRUST_PROXY        set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Firstring, dashboard } from './src/core.js';
import { understand as byWords } from './src/understand.js';
import { claudeUnderstander } from './src/claude.js';
import { twiml, startRecording } from './src/voice.js';
import * as send from './src/send.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch, sender, understander } = {}) {
  const dir = dataDir ?? env.FIRSTRING_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.FIRSTRING_PASSWORD || '';
  const trustProxy = env.FIRSTRING_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const publicUrl = String(env.FIRSTRING_PUBLIC_URL || '').replace(/\/$/, '');
  const webhook = async (url, key, payload) => {
    const body = JSON.stringify(payload);
    const sig = crypto.createHmac('sha256', key).update(body).digest('hex');
    const r = await f(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Firstring-Signature': `sha256=${sig}` }, body, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`your job software answered ${r.status}`);
  };
  const fr = await Firstring.create({ store, secret: secret.toString('base64'), now, publicUrl, send: sender ?? { text: (cfg, m) => send.text(cfg, m, f), webhook }, log: (level, text) => { if (level !== 'ok') log(text); } });
  // Understanding callers: Claude when you've added a key, plain word matching otherwise.
  let smart = { key: null, fn: null };
  fr.understander = understander ?? (async (input) => {
    const key = await fr.open(fr.settings.claude.key).catch(() => null);
    if (!key || !fr.settings.claude.model) return byWords(input);
    if (smart.key !== key || smart.model !== fr.settings.claude.model) smart = { key, model: fr.settings.claude.model, fn: claudeUnderstander({ apiKey: key, model: fr.settings.claude.model, log: (l, t) => fr.log(l, t) }) };
    return smart.fn(input);
  });
  const sample = store.data.settings.twilio.token ?? store.data.settings.claude.key;
  if (sample) { try { await fr.open(sample); } catch { throw new Error('Firstring can\'t read its saved keys with this FIRSTRING_SECRET. Use the secret they were saved with, or enter your Twilio token and Claude key again.'); } }
  const json = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readRaw(req, max) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError('That\'s too big.', 413); chunks.push(c); }
    return Buffer.concat(chunks);
  }
  const readJson = async (req, max = 3e6) => { const t = (await readRaw(req, max)).toString('utf8'); try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); } };
  const readForm = async (req) => Object.fromEntries(new URLSearchParams((await readRaw(req, 20000)).toString('utf8')));

  const xmlOut = (res, body) => { res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
  async function twilioForm(req, res, url) {
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return null; }
    const p = await readForm(req);
    const token = await fr.open(fr.settings.twilio.token).catch(() => '');
    if (!publicUrl || !send.validTwilio(token, `${publicUrl}${url.pathname}${url.search}`, p, req.headers['x-twilio-signature'])) {
      log('Turned away a request that wasn\'t signed by your Twilio account. Check FIRSTRING_PUBLIC_URL matches the address in Twilio, and your auth token under Settings.');
      res.writeHead(403); res.end(); return null;
    }
    return p;
  }
  const hints = () => fr.settings.services.flatMap((x) => [x.name, ...x.words]).slice(0, 60);
  async function voice(req, res, url, step) {
    const p = await twilioForm(req, res, url);
    if (!p) return;
    const opts = { base: publicUrl, hints: hints() };
    if (step === 'incoming') {
      if (fr.callBySid(p.CallSid)) return xmlOut(res, twiml(await fr.heard(p.CallSid, ''), opts));
      return xmlOut(res, twiml(fr.startCall({ sid: p.CallSid, from: p.From }), opts));
    }
    if (step === 'heard') {
      const c = fr.callBySid(p.CallSid);
      if (c && fr.settings.recording && !c.recorded && !c.endedAt) {
        c.recorded = true;
        const t = fr.settings.twilio;
        startRecording({ sid: t.sid, token: await fr.open(t.token) }, p.CallSid, `${publicUrl}/voice/recording`, f).catch((e) => fr.log('warn', `Couldn't start recording a call: ${e.message}`));
      }
      const a = await fr.heard(p.CallSid, p.SpeechResult ?? '', { confidence: p.Confidence ? Number(p.Confidence) : null });
      return xmlOut(res, twiml(a, { ...opts, callerId: a.then === 'dial' ? (c?.from || '') : '' }));
    }
    if (step === 'dialed') {
      const c = fr.dialed(p.CallSid, p.DialCallStatus);
      if (!c || !c.missedTransfer) return xmlOut(res, '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
      const name = fr.ownerName();
      const a = fr.reply(c, `Sorry, ${name} couldn't pick up. I've sent them your number and they'll call you back as soon as they can. Goodbye.`, 'hangup');
      return xmlOut(res, twiml(a, opts));
    }
    if (step === 'status') {
      if (['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(p.CallStatus)) await fr.ended(p.CallSid, { duration: p.CallDuration ?? null });
      res.writeHead(204); return res.end();
    }
    if (step === 'recording') {
      const c = fr.callBySid(p.CallSid);
      if (c && p.RecordingStatus === 'completed') { c.recording = { sid: p.RecordingSid, seconds: Number(p.RecordingDuration) || 0 }; fr.store.save(); }
      res.writeHead(204); return res.end();
    }
    res.writeHead(404); return res.end();
  }
  async function calendar(req, res, token) {
    try { const ics = fr.calendar(token); res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' }); return res.end(ics); } catch { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found.'); }
  }
  async function sms(req, res, url) {
    const p = await twilioForm(req, res, url);
    if (!p) return;
    fr.incomingText(p.From, p.Body);
    return xmlOut(res, '<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-firstring'] !== '1') return json(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return json(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return json(res, 401, { error: password ? 'That password isn\'t right.' : 'Set FIRSTRING_PASSWORD to sign in from another device.' });
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return json(res, 401, { error: 'Please sign in.' });
    if (method !== 'GET' && req.headers['x-firstring'] !== '1') return json(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' ? {} : await readJson(req);
    const r = await dashboard(fr, method, route, body);
    if (r) return json(res, r.status, r.data);
    return json(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let m;
    try {
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if ((m = url.pathname.match(/^\/voice\/(incoming|heard|dialed|status|recording)$/))) return await voice(req, res, url, m[1]);
      if ((m = url.pathname.match(/^\/calendar\/([A-Za-z0-9_-]{20,60})\.ics$/))) return await calendar(req, res, m[1]);
      if (url.pathname === '/twilio/sms') return await sms(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      json(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  server.on('close', () => store.flush());
  Object.assign(server, { store, fr, password });
    return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Firstring is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No FIRSTRING_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.FIRSTRING_PUBLIC_URL) console.log('  No FIRSTRING_PUBLIC_URL set, so links in messages won\'t work.');
  });
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
