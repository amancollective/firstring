import { Store } from '../src/store.js';
import { Firstring } from '../src/core.js';
import * as sim from '../src/sim.js';

export const NOW = sim.DEMO_NOW;
/** Firstring with the demo plumbing company, and a sender that records what would have gone out. */
export async function demo({ setup = true, now = NOW, understand = null } = {}) {
  const clock = { t: now };
  const sent = [];
  const send = { text: async (cfg, m) => { sent.push({ channel: 'text', to: m.to, text: m.body }); }, webhook: async (url, key, payload) => { sent.push({ channel: 'webhook', url, payload }); } };
  const f = await Firstring.create({ store: new Store({ now: () => clock.t }), now: () => clock.t, secret: 'test', publicUrl: 'https://line.example', send, understand, demo: true });
  if (setup) await sim.demoSetup(f, clock);
  else await f.saveSettings(sim.DEMO_SETTINGS);
  f.demo = false;
  f.settings.twilio = { sid: 'AC' + '0'.repeat(32), token: await f.seal('t'), from: '+13105550100' };
  return { f, clock, sent };
}
/** Plays a caller: says each line, returns every reply. */
export async function talk(f, clock, lines, { sid = `CA${Math.random().toString(36).slice(2)}`, from = '+13105550123' } = {}) {
  const replies = [f.startCall({ sid, from })];
  for (const l of lines) { clock.t += 8000; const r = await f.heard(sid, l); replies.push(r); if (r.then !== 'gather') break; }
  return { sid, replies, last: replies.at(-1), call: f.callBySid(sid) };
}
export const at = (iso) => Date.parse(iso);
