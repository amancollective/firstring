// Your business settings, calls, bookings and messages, kept in one JSON file (or in memory,
// for the demo). Your Twilio token and Claude key are kept encrypted.

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const defaultSettings = () => ({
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

export class Store {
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
export async function fileStore(dir, opts = {}) {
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
