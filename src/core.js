// Firstring: answers your calls, asks about the job, books it into a free time, puts urgent
// calls through to you and texts you a summary of every call. Also the dashboard's routes,
// shared by the server and the demo.
// How a call goes: Firstring says who it is (an automated assistant), asks what's needed,
// works out the service and whether it's urgent, asks for the address, the zip code (if you set
// an area) and the caller's name, offers two free times and books the one they choose. Every
// word it says comes from this file and your settings. What the caller said is understood by
// src/understand.js, or by Claude (src/claude.js) if you add a key.
import { newId, newSecret, sealer } from './crypto.js';
import { InputError } from './store.js';
import { local, at, validZone, addDays } from './when.js';
import { cleanPhone, firstName } from './contacts.js';
import { understand as byWords } from './understand.js';

const clean = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const HOUR = 3600e3;
export const cents = (v) => { const n = Math.round(Number(String(v ?? '').replace(/[^\d.-]/g, '')) * 100); return Number.isFinite(n) ? n : NaN; };
/** "+13105550142" as "(310) 555-0142". */
export function nicePhone(p) { const d = String(p ?? '').replace(/\D/g, ''); return d.length === 11 && d[0] === '1' ? `(${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}` : p ?? ''; }
/** "09:00" as "9", "13:30" as "1:30". */
const hourWord = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}`; };
const ampm = (t) => (Number(t.slice(0, 2)) < 12 ? 'AM' : 'PM');
/** "between 9 and 11 AM" or "between 11 AM and 1 PM". */
export const between = (w) => (ampm(w.from) === ampm(w.to) ? `between ${hourWord(w.from)} and ${hourWord(w.to)} ${ampm(w.to)}` : `between ${hourWord(w.from)} ${ampm(w.from)} and ${hourWord(w.to)} ${ampm(w.to)}`);
export const OUTCOMES = { booked: 'Booked', transferred: 'Put through to you', message: 'Message taken', outside: 'Outside your area', 'hung-up': 'Hung up', live: 'On the call now' };

export class Firstring {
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
export async function dashboard(f, method, path, body = {}) {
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
