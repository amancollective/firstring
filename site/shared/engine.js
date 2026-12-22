// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods["crypto"] = (function () {
// Random ids, hashes, and sealing your Twilio and Claude keys with WebCrypto, so the same
// code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (mail and Twilio passwords) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`firstring-tokens:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This token is in a format Firstring doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Firstring couldn\'t open a saved token. Was FIRSTRING_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, sealer };
})();
mods["http"] = (function () {
// JSON (or text) over HTTP for Twilio and your calendar: waits and tries again when a platform
// says to slow down, and turns errors into plain words.

class SourceError extends Error {
  constructor(message, { status = 502, code = 'SOURCE', retryable = false } = {}) { super(message); this.status = status; this.code = code; this.retryable = retryable; }
}

async function request(f, url, { method = 'GET', headers = {}, body, label = 'The platform', tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), explain = () => '', raw = false } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new SourceError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      await sleep(Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60) * 1000);
      continue;
    }
    const text = await res.text();
    if (raw && res.ok) return text;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data;
    const err = Array.isArray(data) ? data[0]?.error : data?.error;
    const msg = (typeof err === 'string' ? err : err?.message) ?? data?.error_description ?? '';
    const own = explain(res.status, data, msg);
    if (own) throw new SourceError(own, { status: res.status === 401 ? 401 : 502, code: res.status === 401 ? 'AUTH' : 'SOURCE' });
    if (res.status === 401) throw new SourceError(`${label} didn't accept the sign-in. Connect it again under Connections.`, { status: 401, code: 'AUTH' });
    throw new SourceError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { retryable: res.status >= 500 });
  }
}

return { SourceError, request };
})();
mods["store"] = (function () {
// Your business settings, calls, bookings and messages, kept in one JSON file (or in memory,
// for the demo). Your Twilio token and Claude key are kept encrypted.

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const defaultSettings = () => ({
  business: 'Your business', owner: '', ownerPhone: '', tz: 'America/Los_Angeles', currency: 'USD',
  hours: { days: [1, 2, 3, 4, 5], from: '08:00', to: '18:00' },
  windows: [{ from: '08:00', to: '10:00' }, { from: '10:00', to: '12:00' }, { from: '13:00', to: '15:00' }, { from: '15:00', to: '17:00' }],
  crews: 1, noticeHours: 2, horizonDays: 10,
  services: [],
  callout: 0, priceNote: 'The exact price is given on site, before any work starts.',
  area: [], outsideArea: 'Sorry, that\'s outside the area we cover.',
  urgent: { words: ['burst', 'flooding', 'flood', 'water everywhere', 'sparks', 'burning smell', 'smoke', 'gas smell', 'smell gas', 'no heat', 'sewage'], forward: true },
  voice: 'Polly.Joanna-Neural', language: 'en-US',
  recording: false,
  twilio: { sid: '', token: null, from: '' },
  claude: { key: null, model: '' },
  jobSoftware: { webhook: '', calendarToken: '' },
});

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, settings: defaultSettings(), calls: [], bookings: [], messages: [], logs: [], ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso(ms = this.now()) { return new Date(ms).toISOString(); }
  get settings() { return this.data.settings; }
  find(kind, id, what) { const x = this.data[kind].find((y) => y.id === id); if (!x) throw new InputError(`That ${what} isn't here any more.`, 404); return x; }
  call(id) { return this.find('calls', id, 'call'); }
  booking(id) { return this.find('bookings', id, 'booking'); }
  log(level, text) {
    this.data.logs.unshift({ at: this.iso(), level, text: String(text).slice(0, 500) });
    if (this.data.logs.length > 500) this.data.logs.length = 500;
    this.save();
  }
}

/** Keeps the store in firstring.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'firstring.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, defaultSettings, Store, fileStore };
})();
mods["when"] = (function () {
// Dates and times in a time zone: yours, or the person you're calling.

const fmts = new Map();
function fmt(tz) {
  if (!fmts.has(tz)) fmts.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }));
  return fmts.get(tz);
}
function validZone(tz) { try { fmt(tz); return true; } catch { return false; } }
/** The wall clock in a time zone. */
function local(ms, tz) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: +p.hour, minute: +p.minute, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/** The moment a wall-clock date and time happens in a time zone. */
function at(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let guess = want;
  for (let i = 0; i < 3; i++) {
    const l = local(guess, tz);
    const [ly, lm, ld] = l.date.split('-').map(Number);
    const [lh, lmi] = l.time.split(':').map(Number);
    guess += want - Date.UTC(ly, lm - 1, ld, lh, lmi);
  }
  return guess;
}
const addDays = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The Monday of the week a date is in. */
function monday(date) { const wd = new Date(`${date}T12:00:00Z`).getUTCDay(); return addDays(date, wd === 0 ? -6 : 1 - wd); }
/** "Tue 8:00 AM" in a time zone. */
function label(ms, tz, { long = false } = {}) {
  const o = long ? { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: tz } : { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: tz };
  return new Intl.DateTimeFormat('en-US', o).format(new Date(ms)).replace(',', '');
}

return { validZone, local, at, addDays, monday, label };
})();
mods["contacts"] = (function () {
// Cleaning contact details, and reading a CSV of clients.

const cleanEmail = (s) => {
  const v = String(s ?? '').trim().toLowerCase();
  if (!v) return '';
  return /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/.test(v) && v.length <= 200 ? v : null;
};

/** Phone numbers as +15551234567. A number without a country code gets the default one. */
function cleanPhone(s, country = '1') {
  const raw = String(s ?? '').trim();
  if (!raw) return '';
  const digits = raw.replace(/[^\d]/g, '');
  if (raw.startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (country === '1' && digits.length === 10) return `+1${digits}`;
  if (country === '1' && digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length >= 8 && digits.length <= 15 ? `+${country}${digits.replace(/^0/, '')}` : null;
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';

/** Rows from CSV text, as objects keyed by the header row (lower case). Handles quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const data = rows.filter((r) => r.some((x) => x.trim()));
  if (!data.length) return [];
  const head = data[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  return data.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}

/** Pulls the usual columns out of a CSV row, whatever the export called them. */
function fromRow(r) {
  const pick = (...keys) => { for (const k of keys) if (r[k]) return r[k]; return ''; };
  const name = pick('name', 'full_name', 'contact', 'contact_name') || [pick('first_name', 'firstname', 'first'), pick('last_name', 'lastname', 'last')].filter(Boolean).join(' ');
  return { name, email: pick('email', 'email_address', 'e_mail'), phone: pick('phone', 'phone_number', 'mobile', 'cell'), company: pick('company', 'business', 'organization', 'organisation'), notes: pick('notes', 'note', 'message') };
}

return { cleanEmail, cleanPhone, firstName, parseCsv, fromRow };
})();
mods["understand"] = (function () {
// Working out what a caller said: which service, whether it's urgent, the address, their name,
// which time they chose, and whether they asked about price, asked for a person or asked if
// they're talking to a machine. This version uses plain word matching and runs anywhere,
// including the demo. With a Claude key, src/claude.js does the same job and understands far
// more ways of saying things; it falls back to this one if Claude can't be reached.
// Either way, Firstring's own code decides what to say next. The understanding only fills in
// the blanks, so prices and times always come from your settings.

const has = (text, words) => words.some((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text));
const STREET = /\b(\d{1,6}[a-z]?\s+(?:[a-z0-9.'-]+\s+){0,4}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|way|court|ct|boulevard|blvd|place|pl|terrace|ter|circle|cir|parkway|pkwy|highway|hwy|trail|trl)\b\.?(?:\s*(?:apartment|apt|unit|suite|#)\s*\w+)?)/i;
const ORDINALS = [['first', 'one', '1', 'earlier', 'earliest', 'former', 'that first'], ['second', 'two', '2', 'later', 'latter', 'other one', 'last one', 'the other']];

/** The empty answer: nothing understood. */
const blank = () => ({ service: null, problem: null, urgent: false, address: null, zip: null, name: null, yes: null, choice: null, asksPrice: false, wantsPerson: false, asksIfMachine: false, done: false });

/**
 * What the caller just said, given where the call is (stage), your services and the times on
 * offer. Returns the fields of blank().
 */
function understand({ stage, text, services = [], offered = [], urgentWords = [] }) {
  const t = String(text ?? '').trim();
  const r = blank();
  if (!t) return r;
  const NUM = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12', noon: '12' };
  const low = t.toLowerCase().replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon)\b/g, (w) => NUM[w]);
  r.asksPrice = /\b(how much|price|prices|cost|costs|charge|charges|quote|fee|rate|expensive)\b/i.test(t);
  r.wantsPerson = /\b(real person|human|someone real|a person|the owner|speak to (?:someone|somebody|him|her|them)|talk to (?:someone|somebody|a person|him|her|them)|operator|representative)\b/i.test(t);
  r.asksIfMachine = /\b(are you|is this|am i (?:talking|speaking) to) (?:a |an )?(robot|real|human|ai|machine|computer|bot|recording|person)\b/i.test(t);
  if (r.asksIfMachine && !/\b(speak|talk|put me through)\b/i.test(t)) r.wantsPerson = false;
  if (/^(yes|yeah|yep|yup|sure|correct|right|ok|okay|that'?s right|sounds good|perfect|great|please|fine)\b/i.test(t)) r.yes = true;
  if (/^(no|nope|nah|not really|that'?s (?:it|all)|nothing else|no thanks|no thank you)\b/i.test(t)) r.yes = false;
  if (/\b(that'?s (?:it|all)|nothing else|no,? thanks|bye|goodbye)\b/i.test(t)) r.done = true;
  r.urgent = has(low, urgentWords) || /\b(emergency|urgent|right now|asap|immediately)\b/i.test(t);
  // The service whose words match best.
  let best = 0;
  for (const s of services) {
    const words = [s.name, ...(s.words ?? [])].map((w) => String(w).toLowerCase()).filter(Boolean);
    const score = Math.max(0, ...words.filter((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(low)).map((w) => w.length));
    if (score > best) { best = score; r.service = s.id; }
  }
  if (stage === 'problem' || r.service) r.problem = t.replace(/^(hi|hello|hey|yes|yeah|so|um|uh)[,.]?\s+/i, '').replace(/\s+/g, ' ').slice(0, 160);
  const street = STREET.exec(t);
  if (street) r.address = street[1].replace(/\s+/g, ' ').replace(/[.,]$/, '');
  else if (stage === 'address' && /\d/.test(t)) r.address = t.replace(/^(it'?s|the address is|we'?re at|i'?m at|at)\s+/i, '').replace(/\s+/g, ' ').slice(0, 120);
  const zip = /\b(\d{5})(?:-\d{4})?\b(?!\s*(?:street|st|avenue|ave|road|rd)\b)/i.exec(t);
  if (zip && (stage === 'zip' || stage === 'address' || r.address)) r.zip = zip[1];
  if (stage === 'zip') r.zip = (t.replace(/\D/g, '').match(/\d{5}/) ?? [null])[0];
  if (stage === 'name') {
    const m = /(?:my name is|name'?s|it'?s|this is|i'?m|i am|call me)\s+([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)/i.exec(t) ?? /^([a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?)\.?$/i.exec(t);
    if (m) r.name = m[1].replace(/\b\w/g, (c) => c.toUpperCase());
  }
  if (stage === 'slot' && offered.length) {
    ORDINALS.forEach((words, i) => { if (i < offered.length && has(t.toLowerCase(), words)) r.choice = i; });
    const onDay = (o) => low.includes(o.day.toLowerCase()) || low.includes(String(o.dayName ?? '').toLowerCase());
    const atHour = (o) => new RegExp(`\\b${o.fromWord}\\b`).test(low);
    offered.forEach((o, i) => { if (r.choice === null && onDay(o) && (atHour(o) || offered.filter((x) => x.date === o.date).length === 1)) r.choice = i; });
    if (r.choice === null) offered.forEach((o, i) => { if (r.choice === null && (atHour(o) || (o.part && low.includes(o.part)))) r.choice = i; });
    if (r.choice === null && r.yes === true && offered.length === 1) r.choice = 0;
    if (/\b(neither|none|no(?:ne)? of (?:those|them)|something else|another (?:day|time)|later in the week|next week)\b/i.test(t)) { r.choice = null; r.yes = false; }
  }
  return r;
}

return { blank, understand };
})();
mods["core"] = (function () {
// Firstring: answers your calls, asks about the job, books it into a free time, puts urgent
// calls through to you and texts you a summary of every call. Also the dashboard's routes,
// shared by the server and the demo.
// How a call goes: Firstring says who it is (an automated assistant), asks what's needed,
// works out the service and whether it's urgent, asks for the address, the zip code (if you set
// an area) and the caller's name, offers two free times and books the one they choose. Every
// word it says comes from this file and your settings. What the caller said is understood by
// src/understand.js, or by Claude (src/claude.js) if you add a key.
const { newId, newSecret, sealer } = mods["crypto"];
const { InputError } = mods["store"];
const { local, at, validZone, addDays } = mods["when"];
const { cleanPhone, firstName } = mods["contacts"];
const { understand: byWords } = mods["understand"];

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const HOUR = 3600e3;
const cents = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')) * 100); return Number.isFinite(n) ? n : NaN; };
/** "+13105550142" as "(310) 555-0142". */
function nicePhone(p) { const d = String(p ?? '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}` : p ?? ''; }
/** "09:00" as "9", "13:30" as "1:30". */
const hourWord = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`; };
const ampm = (t) => (Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM');
/** "between 9 and 11 AM" or "between 11 AM and 1 PM". */
const between = (w) => (ampm(w.from) === ampm(w.to) ? `between ${hourWord(w.from)} and ${hourWord(w.to)} ${ampm(w.to)}` : `between ${hourWord(w.from)} ${ampm(w.from)} and ${hourWord(w.to)} ${ampm(w.to)}`);
const OUTCOMES = { booked: 'Booked', transferred: 'Put through to you', message: 'Message taken', outside: 'Outside your area', 'hung-up': 'Hung up', live: 'On the call now' };

class Firstring {
  constructor({ store, now = () => Date.now(), log = () => {}, publicUrl = '', send = null, understand = null, demo = false }) {
    Object.assign(this, { store, now, logger: log, publicUrl: publicUrl.replace(/\/$/, ''), sender: send, understander: understand, demo });
  }
  static async create(opts) {
    const f = new Firstring(opts);
    f.box = await sealer(opts.secret);
    if (!f.settings.jobSoftware.calendarToken) { f.settings.jobSoftware.calendarToken = newSecret(24); f.store.save(); }
    return f;
  }
  get settings() { return this.store.settings; }
  get data() { return this.store.data; }
  get tz() { return this.settings.tz; }
  log(level, text) { this.store.log(level, text); this.logger(level, text); }
  async open(sealed) { return sealed ? (await this.box.open(sealed)).v : null; }
  async seal(v) { return this.box.seal({ v }); }
  money(c) { return new Intl.NumberFormat('en-US', { style: 'currency', currency: this.settings.currency, minimumFractionDigits: c % 100 ? 2 : 0 }).format(c / 100); }
  ownerName() { return firstName(this.settings.owner) || 'the team'; }

  /* ------------------------------------------------------------ settings */
  async saveSettings(b) {
    const s = this.settings;
    if ('business' in b) s.business = clean(b.business, 80) || 'Your business';
    if ('owner' in b) s.owner = clean(b.owner, 80);
    if ('ownerPhone' in b) { const p = cleanPhone(b.ownerPhone); if (p === null) throw new InputError('That phone number doesn\'t look right.'); s.ownerPhone = p; }
    if ('tz' in b) { if (!validZone(b.tz)) throw new InputError(`"${b.tz}" isn't a time zone. Use one like America/Los_Angeles.`); s.tz = b.tz; }
    if ('currency' in b) { if (!/^[A-Z]{3}$/.test(b.currency)) throw new InputError('Write the currency as a three-letter code, like USD.'); s.currency = b.currency; }
    if (b.hours) {
      const h = { ...s.hours, ...b.hours };
      if (!TIME.test(h.from) || !TIME.test(h.to) || h.from >= h.to) throw new InputError('Choose your hours, with the start before the end.');
      h.days = [...new Set((h.days ?? []).map(Number))].filter((d) => d >= 0 && d <= 6).sort();
      if (!h.days.length) throw new InputError('Choose at least one working day.');
      s.hours = { days: h.days, from: h.from, to: h.to };
    }
    if (b.windows) {
      const w = b.windows.filter((x) => x && (x.from || x.to)).map((x) => { if (!TIME.test(x.from) || !TIME.test(x.to) || x.from >= x.to) throw new InputError('Write each arrival window as a start and an end time.'); return { from: x.from, to: x.to }; }).sort((a, c) => a.from.localeCompare(c.from));
      if (!w.length) throw new InputError('Keep at least one arrival window.');
      s.windows = w;
    }
    for (const [k, lo, hi] of [['crews', 1, 20], ['noticeHours', 0, 72], ['horizonDays', 1, 60]]) if (k in b) { const n = Number(b[k]); if (!(Number.isInteger(n) && n >= lo && n <= hi)) throw new InputError(`Choose a whole number from ${lo} to ${hi}.`); s[k] = n; }
    if (b.services) {
      s.services = b.services.filter((x) => clean(x.name)).map((x) => {
        const from = x.from === '' || x.from == null ? 0 : cents(x.from), to = x.to === '' || x.to == null ? 0 : cents(x.to);
        if (!(from >= 0) || !(to >= 0) || (to && to < from)) throw new InputError(`Write the price range for ${clean(x.name)} as two numbers, lowest first, or leave it empty.`);
        return { id: x.id || newId('sv_'), name: clean(x.name, 60), words: String(Array.isArray(x.words) ? x.words.join(',') : x.words ?? '').split(',').map((w) => clean(w, 40).toLowerCase()).filter(Boolean).slice(0, 20), from, to };
      });
    }
    if ('callout' in b) { const c = b.callout === '' ? 0 : cents(b.callout); if (!(c >= 0)) throw new InputError('Write the call-out fee as a number.'); s.callout = c; }
    if ('priceNote' in b) s.priceNote = clean(b.priceNote, 200);
    if ('area' in b) { const z = String(b.area ?? '').split(/[\s,;]+/).filter(Boolean); if (z.some((x) => !/^\d{5}$/.test(x))) throw new InputError('Write your area as 5-digit zip codes, separated by commas.'); s.area = [...new Set(z)]; }
    if ('outsideArea' in b) s.outsideArea = clean(b.outsideArea, 200) || 'Sorry, that\'s outside the area we cover.';
    if (b.urgent) s.urgent = { words: 'words' in b.urgent ? String(b.urgent.words ?? '').split(',').map((w) => clean(w, 40).toLowerCase()).filter(Boolean) : s.urgent.words, forward: 'forward' in b.urgent ? Boolean(b.urgent.forward) : s.urgent.forward };
    if ('voice' in b) { if (!/^(Polly\.[A-Za-z-]+|Google\.[A-Za-z0-9-]+|man|woman|alice)$/.test(b.voice)) throw new InputError('Choose a Twilio voice, like Polly.Joanna-Neural.'); s.voice = b.voice; }
    if ('recording' in b) s.recording = Boolean(b.recording);
    if (b.twilio) {
      const t = b.twilio;
      const sid = clean(t.sid ?? s.twilio.sid, 64);
      if (sid && !/^AC[0-9a-f]{32}$/i.test(sid)) throw new InputError('Your Twilio account SID starts with AC and has 34 characters.');
      const from = clean(t.from ?? s.twilio.from, 40);
      if (from && !/^\+\d{8,15}$/.test(from)) throw new InputError('Write your Twilio number like +13105550100.');
      s.twilio = { ...s.twilio, sid, from };
      if (t.token) s.twilio.token = await this.seal(String(t.token).trim());
    }
    if (b.claude) {
      if (b.claude.key) { if (!/^sk-ant-[A-Za-z0-9_-]+$/.test(String(b.claude.key).trim())) throw new InputError('Paste a Claude API key. It starts with sk-ant-.'); s.claude.key = await this.seal(String(b.claude.key).trim()); }
      if (b.claude.remove) s.claude.key = null;
      if ('model' in b.claude) { const m = clean(b.claude.model, 60); if (m && !/^claude-[a-z0-9.-]+$/.test(m)) throw new InputError('Write a Claude model ID exactly as Anthropic\'s model list gives it. It starts with claude-.'); s.claude.model = m; }
      if (s.claude.key && !s.claude.model) throw new InputError('Choose the Claude model to use: copy its model ID from Anthropic\'s model list.');
    }
    if (b.jobSoftware) {
      const w = clean(b.jobSoftware.webhook ?? s.jobSoftware.webhook, 300);
      if (w && !/^https:\/\//.test(w)) throw new InputError('The job software address must start with https://.');
      s.jobSoftware.webhook = w;
      if (b.jobSoftware.newCalendarLink || !s.jobSoftware.calendarToken) s.jobSoftware.calendarToken = newSecret(24);
    }
    this.store.save();
  }
  service(id) { return this.settings.services.find((x) => x.id === id) ?? null; }
  textReady() { const t = this.settings.twilio; return this.demo || Boolean(t.sid && t.token && t.from); }

  /* ------------------------------------------------------------ free times */
  /** Arrival windows with room left, from now on. */
  freeWindows({ limit = 50, skip = [] } = {}) {
    const s = this.settings, out = [];
    const today = local(this.now(), this.tz).date;
    for (let i = 0; i <= s.horizonDays && out.length < limit; i++) {
      const date = addDays(today, i);
      const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
      if (!s.hours.days.includes(wd)) continue;
      for (const w of s.windows) {
        const start = at(date, w.from, this.tz);
        if (start < this.now() + s.noticeHours * HOUR) continue;
        const key = `${date} ${w.from}`;
        if (skip.includes(key)) continue;
        const taken = this.data.bookings.filter((b) => b.status === 'booked' && b.date === date && b.from === w.from).length;
        if (taken < s.crews) out.push(this.windowView(date, w));
        if (out.length >= limit) break;
      }
    }
    return out;
  }
  windowView(date, w) {
    const today = local(this.now(), this.tz).date;
    const dayName = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
    const day = date === today ? 'today' : date === addDays(today, 1) ? 'tomorrow' : dayName;
    return { key: `${date} ${w.from}`, date, from: w.from, to: w.to, day, dayName, label: `${day} ${between(w)}`, short: `${dayName.slice(0, 3)} ${hourWord(w.from)} to ${hourWord(w.to)} ${ampm(w.to).toLowerCase()}`, fromWord: hourWord(w.from), part: mins(w.from) < 720 ? 'morning' : 'afternoon', at: at(date, w.from, this.tz) };
  }
  withinHours(ms = this.now()) { const h = this.settings.hours, l = local(ms, this.tz); return h.days.includes(l.weekday) && l.time >= h.from && l.time < h.to; }

  /* ------------------------------------------------------------ calls */
  /** A call comes in. Returns what to say first. */
  startCall({ sid, from, test = false }) {
    const c = { id: newId('ca_'), sid: sid || newId('test_'), from: cleanPhone(from) || String(from ?? ''), startedAt: this.store.iso(), endedAt: null, test, stage: 'problem', tries: 0, offers: 0, offeredKeys: [], offered: [], data: { service: null, problem: null, urgent: false, address: null, zip: null, name: null, note: '' }, turns: [], outcome: 'live', booking: null, transferred: false, recorded: false, summarySent: false };
    this.data.calls.unshift(c);
    if (this.data.calls.length > 3000) this.data.calls.length = 3000;
    const s = this.settings;
    return this.reply(c, `Thanks for calling ${s.business}. You're speaking with an automated assistant.${s.recording ? ' This call is recorded.' : ''} How can I help today?`);
  }
  callBySid(sid) { return this.data.calls.find((c) => c.sid === sid) ?? null; }
  reply(c, say, then = 'gather', extra = {}) {
    c.turns.push({ who: 'line', text: say, at: this.store.iso() });
    this.store.save();
    return { say, then, voice: this.settings.voice, language: this.settings.language, ...extra };
  }
  ask(c) {
    switch (c.stage) {
      case 'problem': return 'Could you tell me a little more about the job?';
      case 'address': return 'What\'s the address for the job?';
      case 'zip': return 'And what\'s the zip code there?';
      case 'name': return 'And what\'s your name?';
      case 'slot': return this.offer(c);
      case 'message': return `What would you like me to tell ${this.ownerName()}?`;
      default: return 'Is there anything else?';
    }
  }
  offer(c) {
    const free = this.freeWindows({ limit: 2, skip: c.offeredKeys });
    c.offered = free;
    c.offers++;
    if (!free.length) return null;
    c.offeredKeys.push(...free.map((w) => w.key));
    return free.length === 1 ? `We can be there ${free[0].label}. Does that work?` : `We can be there ${free[0].label}, or ${free[1].label}. Which is better for you?`;
  }
  priceLine(c) {
    const s = this.settings, svc = this.service(c.data.service);
    const fee = s.callout ? ` The call-out fee is ${this.money(s.callout)}.` : '';
    if (svc && svc.from) return `For ${svc.name.toLowerCase()}, the price is usually ${svc.to && svc.to !== svc.from ? `between ${this.money(svc.from)} and ${this.money(svc.to)}` : `about ${this.money(svc.from)}`}.${fee} ${s.priceNote}`.trim();
    return `It depends on the job, so we give you the price on site.${fee}`.trim();
  }
  canPutThrough() { return Boolean(this.settings.ownerPhone); }
  /** What the caller said, and what to say back. */
  async heard(sid, speech, { confidence = null } = {}) {
    const c = this.callBySid(sid);
    if (!c || c.endedAt) return { say: 'Sorry, this call has ended. Goodbye.', then: 'hangup', voice: this.settings.voice, language: this.settings.language };
    const text = clean(speech, 600);
    c.turns.push({ who: 'caller', text, at: this.store.iso(), confidence });
    if (!text) {
      c.silences = (c.silences ?? 0) + 1;
      if (c.silences >= 2) { c.outcome = c.booking ? 'booked' : 'message'; c.data.note = c.data.note || 'No answer on the line.'; return this.reply(c, `I can't hear anything, so I'll ask ${this.ownerName()} to call you back on this number. Goodbye.`, 'hangup'); }
      return this.reply(c, `Sorry, I didn't catch that. ${this.ask(c) ?? ''}`.trim());
    }
    const s = this.settings;
    const u = await (this.understander ?? byWords)({ stage: c.stage, text, services: s.services, offered: c.offered, urgentWords: s.urgent.words, history: c.turns });
    if (u.service && !this.service(u.service)) u.service = null;
    if (u.zip && !/^\d{5}$/.test(u.zip)) u.zip = null;
    const before = [];
    if (u.asksIfMachine) before.push(`Yes, I'm an automated assistant for ${s.business}. I can book the job in, or pass a message to ${this.ownerName()}.`);
    if (c.stage === 'problem' || (!c.data.service && u.service)) { c.data.service = u.service ?? c.data.service; c.data.problem = u.problem ?? c.data.problem; }
    if (u.urgent) c.data.urgent = true;
    if (u.address && !c.data.address) c.data.address = u.address;
    if (u.zip && !c.data.zip) c.data.zip = u.zip;
    if (u.name && !c.data.name) c.data.name = u.name;
    if (u.asksPrice) before.push(this.priceLine(c));
    // Urgent: straight to you, if you said so and gave a number.
    if (c.data.urgent && s.urgent.forward && this.canPutThrough() && !c.transferred && c.stage !== 'more') {
      c.transferred = true; c.outcome = 'transferred';
      return this.reply(c, `${before.join(' ')} That sounds urgent, so I'm putting you through to ${this.ownerName()} now. Please hold.`.trim(), 'dial', { dial: s.ownerPhone });
    }
    if (u.wantsPerson && !c.transferred) {
      if (this.canPutThrough() && this.withinHours()) { c.transferred = true; c.outcome = c.booking ? 'booked' : 'transferred'; return this.reply(c, `${before.join(' ')} Of course. I'm putting you through to ${this.ownerName()} now.`.trim(), 'dial', { dial: s.ownerPhone }); }
      before.push(`${this.ownerName() === 'the team' ? 'Nobody' : this.ownerName()} can't come to the phone right now, but I can book you in or pass a message on.`);
    }
    const next = (stage) => { c.stage = stage; c.tries = 0; };
    const retry = (max = 2) => { c.tries++; return c.tries >= max; };
    switch (c.stage) {
      case 'problem':
        if (c.data.service || (c.data.problem && c.data.problem.split(' ').length >= 3 && !u.asksPrice && !u.asksIfMachine && !u.wantsPerson)) next('address');
        else if (retry()) next('message');
        break;
      case 'address':
        if (c.data.address) next(s.area.length && !c.data.zip ? 'zip' : 'name');
        else if (retry()) next('message');
        break;
      case 'zip':
        if (c.data.zip || retry(1)) next('name');
        break;
      case 'name':
        if (c.data.name || retry(1)) { c.data.name = c.data.name || null; next('slot'); }
        break;
      case 'slot':
        if (u.choice !== null && c.offered[u.choice]) {
          const b = this.book(c, c.offered[u.choice]);
          if (b) { next('more'); return this.reply(c, `${before.join(' ')} You're booked for ${c.offered[u.choice].label} at ${c.data.address}. ${this.ownerName() === 'the team' ? 'We\'ll' : `${this.ownerName()} will`} text you to confirm. Is there anything else I can help with?`.trim()); }
          before.push('Sorry, that time has just been taken.');
        } else if (u.yes !== false && !u.asksPrice && !u.asksIfMachine && !u.wantsPerson) {
          before.push('Sorry, I didn\'t catch which time.');
          return this.reply(c, `${before.join(' ')} ${c.offered.length === 2 ? `Was it ${c.offered[0].label}, or ${c.offered[1].label}?` : `Does ${c.offered[0]?.label ?? 'that'} work?`}`.trim());
        }
        if (u.choice === null && (u.yes === false || before.some((x) => x.startsWith('Sorry, that time'))) && c.offers >= 3) { next('message'); before.push('I\'m running out of times to offer.'); }
        break;
      case 'message':
        c.data.note = text;
        c.outcome = 'message';
        return this.reply(c, `${before.join(' ')} Thanks${c.data.name ? `, ${firstName(c.data.name)}` : ''}. I'll pass that on to ${this.ownerName()}, who'll call you back on this number. Goodbye.`.trim(), 'hangup');
      case 'more':
        if (u.done || u.yes === false) return this.reply(c, `${before.join(' ')} Thanks for calling ${s.business}. Goodbye.`.trim(), 'hangup');
        if (u.asksPrice || u.asksIfMachine) return this.reply(c, `${before.join(' ')} Anything else?`.trim());
        c.data.note = text;
        return this.reply(c, `${before.join(' ')} I'll add that to your booking for ${this.ownerName()}. Thanks for calling ${s.business}. Goodbye.`.trim(), 'hangup');
      default: break;
    }
    // Outside your area?
    if (c.data.zip && s.area.length && !s.area.includes(c.data.zip) && c.outcome === 'live') {
      c.outcome = 'outside';
      return this.reply(c, `${before.join(' ')} ${s.outsideArea} I'll let ${this.ownerName()} know you called. Goodbye.`.trim(), 'hangup');
    }
    let q = this.ask(c);
    if (c.stage === 'slot' && q === null) { next('message'); q = `I don't have a free time to offer in the next ${s.horizonDays} days. ${this.ask(c)}`; }
    if (c.stage === 'message' && !before.length && c.tries === 0 && !c.data.note) before.push(c.data.problem ? 'I\'ll pass this on so you get a call back.' : 'I\'ll take a message so you get a call back.');
    return this.reply(c, `${before.join(' ')} ${q}`.trim());
  }
  book(c, w) {
    if (!this.freeWindows({ limit: 500 }).some((x) => x.key === w.key)) return null;
    const svc = this.service(c.data.service);
    const b = { id: newId('bk_'), call: c.id, date: w.date, from: w.from, to: w.to, at: w.at, service: svc?.name ?? 'Job', problem: c.data.problem ?? '', address: c.data.address ?? '', zip: c.data.zip ?? '', name: c.data.name ?? '', phone: c.from, urgent: c.data.urgent, status: c.test ? 'test' : 'booked', notes: '', createdAt: this.store.iso() };
    this.data.bookings.push(b);
    c.booking = b.id; c.outcome = 'booked';
    this.store.save();
    return b;
  }
  /** A put-through call finished: answered by you, or not. */
  dialed(sid, dialStatus) {
    const c = this.callBySid(sid);
    if (!c) return null;
    if (dialStatus !== 'completed' && dialStatus !== 'answered') c.missedTransfer = true;
    this.store.save();
    return c;
  }
  /** The call ended (Twilio's status callback). Texts you the summary, once. */
  async ended(sid, { duration = null } = {}) {
    const c = this.callBySid(sid);
    if (!c || c.endedAt) return c;
    c.endedAt = this.store.iso();
    if (duration !== null) c.seconds = Number(duration) || 0;
    if (c.outcome === 'live') c.outcome = c.booking ? 'booked' : 'hung-up';
    this.store.save();
    if (!c.summarySent) { c.summarySent = true; await this.summarize(c); }
    return c;
  }
  summary(c) {
    const b = c.booking ? this.data.bookings.find((x) => x.id === c.booking) : null;
    const who = `${c.data.name ? `${c.data.name}, ` : ''}${nicePhone(c.from) || 'number withheld'}`;
    const job = [this.service(c.data.service)?.name ?? null, c.data.problem?.replace(/[.!?]+$/, '')].filter(Boolean).join(': ');
    const note = c.data.note ? ` Note: "${c.data.note}"` : '';
    switch (c.outcome) {
      case 'booked': return `New booking: ${job || 'a job'}${b?.address ? ` at ${b.address}` : ''}, ${b ? `${this.windowView(b.date, b).short}` : ''}. Caller: ${who}.${c.data.urgent ? ' They said it was urgent.' : ''}${note}`;
      case 'transferred': return `${c.missedTransfer ? 'Urgent call you missed' : 'Call put through to you'}: ${job || 'no details'}${c.data.address ? ` at ${c.data.address}` : ''}. Caller: ${who}.${c.missedTransfer ? ' Call them back.' : ''}`;
      case 'message': return `Message from ${who}: ${c.data.note || job || 'no details'}${job && c.data.note ? ` (about: ${job})` : ''}. Please call back.`;
      case 'outside': return `Caller outside your area (${c.data.zip}): ${job || 'no details'}. Caller: ${who}.`;
      default: return `A caller hung up before booking${job ? ` (${job})` : ''}. Caller: ${who}.`;
    }
  }
  async summarize(c) {
    const text = this.summary(c);
    c.summary = text;
    if (c.test) { this.store.save(); return; }
    const s = this.settings;
    if (s.ownerPhone && this.textReady()) {
      try { if (!this.demo) { const t = s.twilio; await this.sender.text({ sid: t.sid, token: await this.open(t.token), from: t.from }, { to: s.ownerPhone, body: text }); } this.record('summary', s.ownerPhone, text, 'sent'); } catch (e) { this.record('summary', s.ownerPhone, text, 'failed', e.message); this.log('warn', `Couldn't text you the call summary: ${e.message}`); }
    }
    if (c.booking && s.jobSoftware.webhook && this.sender?.webhook && !this.demo) {
      const b = this.data.bookings.find((x) => x.id === c.booking);
      try { await this.sender.webhook(s.jobSoftware.webhook, s.jobSoftware.calendarToken, { type: 'booking.created', booking: this.bookingView(b) }); } catch (e) { this.log('warn', `Couldn't send the booking to your job software: ${e.message}`); }
    }
    this.store.save();
  }
  record(kind, to, text, status, error = null) {
    this.data.messages.unshift({ id: newId('ms_'), at: this.store.iso(), kind, to, text, status, error });
    if (this.data.messages.length > 3000) this.data.messages.length = 3000;
  }
  /** A text to your Twilio number. Firstring texts only you, so it just notes replies. */
  incomingText(from, body) { this.log('ok', `A text came in from ${nicePhone(cleanPhone(from))}: "${clean(body, 160)}". Firstring doesn't answer texts.`); }

  /* ------------------------------------------------------------ bookings */
  bookingView(b) { return { ...b, window: this.windowView(b.date, b).label.replace(/^(today|tomorrow) /, ''), when: this.windowView(b.date, b).short, phoneNice: nicePhone(b.phone) }; }
  async saveBooking(id, body) {
    if (!id) {
      const w = this.settings.windows.find((x) => x.from === body.from);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date ?? '') || !w) throw new InputError('Choose a day and an arrival window.');
      const b = { id: newId('bk_'), call: null, date: body.date, from: w.from, to: w.to, at: at(body.date, w.from, this.tz), service: clean(body.service, 60) || 'Job', problem: clean(body.problem, 160), address: clean(body.address, 120), zip: '', name: clean(body.name, 80), phone: cleanPhone(body.phone) || '', urgent: false, status: 'booked', notes: clean(body.notes, 500), createdAt: this.store.iso() };
      if (!b.name && !b.phone) throw new InputError('Add a name or a phone number.');
      this.data.bookings.push(b);
      this.store.save();
      return b;
    }
    const b = this.store.booking(id);
    if ('status' in body) { if (!['booked', 'done', 'canceled'].includes(body.status)) throw new InputError('Choose booked, done or cancelled.'); b.status = body.status; }
    if ('notes' in body) b.notes = clean(body.notes, 500);
    if ('address' in body) b.address = clean(body.address, 120);
    this.store.save();
    return b;
  }
  /** Your bookings as a calendar (iCalendar), for your phone's calendar or job software. */
  calendar(token) {
    const s = this.settings;
    if (!token || token !== s.jobSoftware.calendarToken) throw new InputError('Not found.', 404);
    const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const esc = (t) => String(t ?? '').replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
    const fold = (line) => line.match(/.{1,74}/g).join('\r\n ');
    const ev = this.data.bookings.filter((b) => b.status === 'booked' || b.status === 'done').map((b) => [
      'BEGIN:VEVENT', `UID:${b.id}@firstring`, `DTSTAMP:${stamp(Date.parse(b.createdAt))}`, `DTSTART:${stamp(b.at)}`, `DTEND:${stamp(at(b.date, b.to, this.tz))}`,
      fold(`SUMMARY:${esc(`${b.service}: ${b.name || nicePhone(b.phone)}`)}`), fold(`LOCATION:${esc(b.address)}`), fold(`DESCRIPTION:${esc(`${b.problem}\nCaller: ${b.name} ${nicePhone(b.phone)}${b.notes ? `\nNotes: ${b.notes}` : ''}`)}`), 'END:VEVENT',
    ].join('\r\n'));
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//Firstring//${esc(s.business)}//EN`, 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${esc(s.business)} bookings`, ...ev, 'END:VCALENDAR', ''].join('\r\n');
  }

  /* ------------------------------------------------------------ views */
  callView(c) {
    const b = c.booking ? this.data.bookings.find((x) => x.id === c.booking) : null;
    return { id: c.id, from: c.from, fromNice: nicePhone(c.from) || 'Number withheld', at: c.startedAt, seconds: c.seconds ?? null, outcome: c.outcome, outcomeLabel: OUTCOMES[c.outcome] ?? c.outcome, test: c.test, name: c.data.name, problem: c.data.problem, service: this.service(c.data.service)?.name ?? null, urgent: c.data.urgent, address: c.data.address, zip: c.data.zip, note: c.data.note, booking: b ? this.bookingView(b) : null, turns: c.turns, summary: c.summary ?? null, recording: c.recording ?? null, missedTransfer: Boolean(c.missedTransfer) };
  }
  state() {
    const s = this.settings, t = this.now(), today = local(t, this.tz).date;
    const weekAgo = new Date(t - 7 * 864e5).toISOString();
    const recent = this.data.calls.filter((c) => !c.test && c.startedAt >= weekAgo);
    return {
      demo: this.demo, now: t, today, publicUrl: this.publicUrl, outcomes: OUTCOMES, textReady: this.textReady(), smart: Boolean(s.claude.key) || false,
      settings: { ...s, twilio: { sid: s.twilio.sid, from: s.twilio.from, tokenSet: Boolean(s.twilio.token) }, claude: { model: s.claude.model, keySet: Boolean(s.claude.key) }, services: s.services.map((x) => ({ ...x, fromMoney: x.from ? this.money(x.from) : '', toMoney: x.to ? this.money(x.to) : '' })), calloutMoney: s.callout ? this.money(s.callout) : '' },
      calendarUrl: s.jobSoftware.calendarToken ? `${this.publicUrl}/calendar/${s.jobSoftware.calendarToken}.ics` : null,
      week: { calls: recent.length, booked: recent.filter((c) => c.outcome === 'booked').length, transferred: recent.filter((c) => c.outcome === 'transferred').length, messages: recent.filter((c) => c.outcome === 'message').length, afterHours: recent.filter((c) => !this.withinHours(Date.parse(c.startedAt))).length },
      calls: this.data.calls.slice(0, 300).map((c) => this.callView(c)),
      bookings: this.data.bookings.filter((b) => b.date >= addDays(today, -14) && b.status !== 'test').sort((a, b) => a.at - b.at).map((b) => this.bookingView(b)),
      free: this.freeWindows({ limit: 8 }),
      messages: this.data.messages.slice(0, 200),
      logs: this.data.logs.slice(0, 200),
    };
  }
}

/** The dashboard's routes. */
async function dashboard(f, method, path, body = {}) {
  let m;
  const ok = (data, status = 200) => ({ status, data });
  const st = (extra = {}) => ok({ ...f.state(), ...extra });
  try {
    if (path === '/api/state' && method === 'GET') return st();
    if (path === '/api/settings' && method === 'POST') { await f.saveSettings(body); return st({ message: 'Saved.' }); }
    if (path === '/api/bookings' && method === 'POST') { const b = await f.saveBooking(null, body); return st({ booking: b.id, message: 'Booked.' }); }
    if ((m = path.match(/^\/api\/bookings\/(bk_[a-z0-9]+)$/)) && method === 'POST') { await f.saveBooking(m[1], body); return st({ message: 'Saved.' }); }
    // Try a call: you play the caller, in the dashboard. Nothing is texted and nothing is booked for real.
    if (path === '/api/try/start' && method === 'POST') { const r = f.startCall({ sid: null, from: body.from || '+13105550199', test: true }); return st({ trial: f.data.calls[0].sid, line: r }); }
    if (path === '/api/try/say' && method === 'POST') {
      const c = f.callBySid(String(body.sid ?? ''));
      if (!c || !c.test) return { status: 404, data: { error: 'That practice call has ended. Start another.' } };
      const r = await f.heard(c.sid, body.text);
      if (r.then !== 'gather') await f.ended(c.sid);
      return st({ trial: c.sid, line: r });
    }
    return null;
  } catch (e) {
    if (e instanceof InputError) return { status: e.status ?? 400, data: { error: e.message } };
    throw e;
  }
}

return { cents, nicePhone, between, OUTCOMES, Firstring, dashboard };
})();
mods["sim"] = (function () {
// The demo: a made-up plumbing company and a day of calls, run through the same code as real
// calls, with simple word matching for understanding. Used by the in-browser demo, the tests and
// the screenshots. Nothing is sent and nobody here is real.

const DEMO_NOW = Date.parse('2026-12-16T22:31:00Z'); // a Wednesday, 2:31 PM in Los Angeles
const T = (iso) => Date.parse(iso);

const DEMO_SETTINGS = {
  business: 'Ortiz Plumbing', owner: 'Marco Ortiz', ownerPhone: '+1 310 555 0142', tz: 'America/Los_Angeles', currency: 'USD',
  hours: { days: [1, 2, 3, 4, 5, 6], from: '08:00', to: '18:00' },
  windows: [{ from: '09:00', to: '11:00' }, { from: '11:00', to: '13:00' }, { from: '13:00', to: '15:00' }, { from: '15:00', to: '17:00' }],
  crews: 1, noticeHours: 2, horizonDays: 10, callout: '89',
  services: [
    { id: 'sv_drain', name: 'Drain clearing', words: 'drain, drains, clog, clogged, blocked, backed up, slow drain, won\'t drain, won\'t flush, overflowing', from: '150', to: '300' },
    { id: 'sv_heater', name: 'Water heater repair or replacement', words: 'water heater, hot water, heater, tank, pilot light', from: '1200', to: '2400' },
    { id: 'sv_leak', name: 'Leak detection and repair', words: 'leak, leaking, leaks, drip, dripping, puddle, water stain, damp, burst, pipe', from: '200', to: '450' },
    { id: 'sv_fixture', name: 'Fixture installs', words: 'install, new toilet, toilet, faucet, tap, sink, shower, garbage disposal', from: '180', to: '600' },
  ],
  area: '90210, 90211, 90212, 90024, 90025', outsideArea: 'Sorry, that\'s outside the area we cover.',
  urgent: { words: 'burst, flooding, flood, water everywhere, water on the floor, sewage, gas smell, smell gas, no water', forward: true },
};

/** A scripted caller: each line is said in turn, until the line ends the call. */
async function call(f, clock, iso, from, lines, { dial = 'completed' } = {}) {
  clock.t = T(iso);
  const sid = `CA_demo_${Math.abs(clock.t % 1e9)}`;
  let r = f.startCall({ sid, from });
  for (const line of lines) {
    clock.t += 9000;
    r = await f.heard(sid, line);
    if (r.then === 'dial') { clock.t += 60000; f.dialed(sid, dial); break; }
    if (r.then === 'hangup') break;
  }
  clock.t += 5000;
  await f.ended(sid, { duration: Math.round((clock.t - T(iso)) / 1000) });
  return f.callBySid(sid);
}

async function demoSetup(f, clock) {
  const start = clock.t;
  clock.t = T('2026-12-01T17:00:00Z');
  await f.saveSettings({ ...DEMO_SETTINGS, jobSoftware: { webhook: '' } });
  await call(f, clock, '2026-12-14T19:05:00Z', '+1 626 555 0177', ['My kitchen sink is clogged and won\'t drain.', '400 Colorado Boulevard, Pasadena, 91101']);
  await call(f, clock, '2026-12-15T17:20:00Z', '+1 310 555 0190', ['Hi, I think there\'s a leak under the bathroom floor, there\'s a water stain on the ceiling below.']);
  await call(f, clock, '2026-12-16T05:40:00Z', '+1 310 555 0163', ['We\'ve had no hot water since this morning.', 'It\'s 18 Elm Drive, 90024.', 'Priya.', 'The first one please.', 'No, that\'s all, thanks.']);
  await call(f, clock, '2026-12-16T16:42:00Z', '+1 310 555 0158', ['Hi, the kitchen drain is blocked and the sink won\'t empty.', '5 Maple Street, 90211.', 'My name is Ben Carter.', 'The second one.', 'Are you a real person?', 'No, that\'s it. Bye.']);
  await call(f, clock, '2026-12-16T18:15:00Z', '+1 310 555 0131', ['There\'s a burst pipe and water on the floor in the laundry room!']);
  await call(f, clock, '2026-12-16T20:03:00Z', '+1 424 555 0117', ['How much would it cost to put in a new toilet?', '301 Palm Avenue, 90212', 'Sofia Reyes', 'The first one works.', 'No thanks.']);
  await call(f, clock, '2026-12-16T22:14:00Z', '+1 555 014 2290', ['Hi, our water heater is leaking. There\'s a puddle in the garage.', '22 Oak Avenue.', '90210', 'It\'s Dana.', 'Thursday morning, nine to eleven works.', 'No, that\'s all.']);
  // This morning's job is done.
  const priya = f.data.bookings.find((b) => b.name === 'Priya');
  if (priya) priya.status = 'done';
  clock.t = start;
  f.log('ok', 'Demo set up: Ortiz Plumbing.');
}

return { DEMO_NOW, DEMO_SETTINGS, demoSetup };
})();
window.FirstringEngine = mods;
})();
