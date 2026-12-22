import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demo, talk, at } from './helpers.js';
import { understand } from '../src/understand.js';
import { dashboard } from '../src/core.js';

test('a caller is told it is an automated assistant, then booked into a free window', async () => {
  const { f, clock, sent } = await demo();
  const { replies, last, sid, call } = await talk(f, clock, ['My shower drain is clogged and the water won\'t go down.', '14 Pine Street, 90025', 'Lee', 'The first one.', 'No thanks.']);
  assert.match(replies[0].say, /^Thanks for calling Ortiz Plumbing\. You're speaking with an automated assistant\. How can I help today\?$/);
  assert.equal(replies[1].say, 'What\'s the address for the job?');
  assert.equal(replies[3].say, 'We can be there tomorrow between 11 AM and 1 PM, or tomorrow between 1 and 3 PM. Which is better for you?');
  assert.match(replies[4].say, /^You're booked for tomorrow between 11 AM and 1 PM at 14 Pine Street\. Marco will text you to confirm\./);
  assert.equal(last.then, 'hangup');
  assert.equal(call.data.service, 'sv_drain');
  const b = f.data.bookings.find((x) => x.id === call.booking);
  assert.equal(b.date, '2026-12-17');
  assert.equal(b.from, '11:00');
  // That window is now full (one crew), so the next caller isn't offered it.
  assert.ok(!f.freeWindows().some((w) => w.key === '2026-12-17 11:00'));
  await f.ended(sid, { duration: 61 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '+13105550142');
  assert.equal(sent[0].text, 'New booking: Drain clearing: My shower drain is clogged and the water won\'t go down at 14 Pine Street, Thu 11 to 1 pm. Caller: Lee, (310) 555-0123.');
  await f.ended(sid, { duration: 61 }); // Twilio can say twice: one text only.
  assert.equal(sent.length, 1);
});

test('prices come only from your ranges, and questions about AI get a straight answer', async () => {
  const { f, clock } = await demo();
  const r1 = await talk(f, clock, ['Is this a robot?']);
  assert.match(r1.last.say, /^Yes, I'm an automated assistant for Ortiz Plumbing\./);
  const r2 = await talk(f, clock, ['How much do you charge to fix a leaking pipe?']);
  assert.match(r2.last.say, /For leak detection and repair, the price is usually between \$200 and \$450\. The call-out fee is \$89\. The exact price is given on site/);
  const r3 = await talk(f, clock, ['How much is it?']);
  assert.match(r3.last.say, /It depends on the job, so we give you the price on site\. The call-out fee is \$89\./);
  for (const r of [r1, r2, r3]) for (const x of r.replies) for (const n of x.say.match(/\$[\d,]+/g) ?? []) assert.ok(['$200', '$450', '$89'].includes(n), `unexpected price ${n}`);
});

test('urgent calls are put through to you; if you miss it, the caller is told and you get a text', async () => {
  const { f, clock, sent } = await demo();
  const { last, sid } = await talk(f, clock, ['Water everywhere, the pipe under the sink burst!']);
  assert.equal(last.then, 'dial');
  assert.equal(last.dial, '+13105550142');
  f.dialed(sid, 'no-answer');
  await f.ended(sid, { duration: 40 });
  assert.match(sent[0].text, /^Urgent call you missed: Leak detection and repair: .* Call them back\.$/);
  // With forwarding off, it books as usual.
  await f.saveSettings({ urgent: { forward: false } });
  const r = await talk(f, clock, ['A pipe burst in the garage.']);
  assert.equal(r.last.then, 'gather');
  assert.equal(r.call.data.urgent, true);
});

test('outside your area, asking for a person, silence and no free times', async () => {
  const { f, clock } = await demo();
  const out = await talk(f, clock, ['The toilet is clogged.', '9 Lake Drive, 91101']);
  assert.match(out.last.say, /^Sorry, that's outside the area we cover\./);
  assert.equal(out.call.outcome, 'outside');
  const zipAsk = await talk(f, clock, ['The toilet is clogged.', '9 Lake Drive']);
  assert.equal(zipAsk.last.say, 'And what\'s the zip code there?');
  // Asking for a person during your hours puts them through; after hours it carries on.
  const person = await talk(f, clock, ['Can I speak to someone please?']);
  assert.equal(person.last.then, 'dial');
  clock.t = at('2026-12-17T05:00:00Z'); // 9 PM
  const late = await talk(f, clock, ['Can I speak to someone please?']);
  assert.match(late.last.say, /Marco can't come to the phone right now, but I can book you in or pass a message on\./);
  const quiet = await talk(f, clock, ['', '']);
  assert.equal(quiet.last.then, 'hangup');
  assert.equal(quiet.call.outcome, 'message');
  // Nothing free: a message is taken instead.
  await f.saveSettings({ horizonDays: 1, crews: 1 });
  for (const w of f.freeWindows({ limit: 50 })) f.data.bookings.push({ id: `bk_full${w.from.slice(0, 2)}`, date: w.date, from: w.from, to: w.to, at: w.at, status: 'booked', createdAt: f.store.iso() });
  const full = await talk(f, clock, ['The kitchen drain is blocked.', '5 Elm Drive 90024', 'Sam', 'Please ask Marco to call me tomorrow.']);
  assert.match(full.replies[3].say, /I don't have a free time to offer in the next 1 days\. What would you like me to tell Marco\?/);
  assert.equal(full.call.outcome, 'message');
  assert.equal(full.call.data.note, 'Please ask Marco to call me tomorrow.');
});

test('word matching: services, addresses, names and chosen times', () => {
  const services = [{ id: 'a', name: 'Drain clearing', words: ['drain', 'clog'] }, { id: 'b', name: 'Water heater', words: ['water heater', 'hot water'] }, { id: 'c', name: 'Leaks', words: ['leak', 'leaking', 'puddle'] }];
  assert.equal(understand({ stage: 'problem', text: 'Our water heater is leaking, there\'s a puddle.', services }).service, 'b');
  assert.equal(understand({ stage: 'address', text: 'It\'s 22 Oak Avenue, 90210', services }).address, '22 Oak Avenue');
  assert.equal(understand({ stage: 'address', text: 'It\'s 22 Oak Avenue, 90210', services }).zip, '90210');
  assert.equal(understand({ stage: 'name', text: 'my name is dana smith', services }).name, 'Dana Smith');
  const offered = [{ day: 'tomorrow', dayName: 'Thursday', date: '2026-12-17', fromWord: '9', part: 'morning' }, { day: 'tomorrow', dayName: 'Thursday', date: '2026-12-17', fromWord: '11', part: 'morning' }];
  assert.equal(understand({ stage: 'slot', text: 'The second one', offered }).choice, 1);
  assert.equal(understand({ stage: 'slot', text: 'Thursday at eleven please', offered }).choice, 1);
  assert.equal(understand({ stage: 'slot', text: 'neither of those', offered }).choice, null);
  assert.equal(understand({ stage: 'problem', text: 'Are you a real person?' }).wantsPerson, false);
});

test('a Claude understanding that goes wrong never changes what is said', async () => {
  const lies = async () => ({ service: 'sv_nope', problem: 'x', urgent: false, address: '1 Fake St', zip: '00000', name: 'Bob', yes: true, choice: 7, asksPrice: true, wantsPerson: false, asksIfMachine: false, done: false });
  const { f, clock } = await demo({ understand: lies });
  const r = await talk(f, clock, ['Hello?']);
  assert.match(r.last.say, /It depends on the job/);
  for (const n of r.last.say.match(/\$[\d,]+/g) ?? []) assert.equal(n, '$89');
});

test('the calendar feed, the job software webhook, bookings and settings checks', async () => {
  const { f, clock, sent } = await demo();
  await f.saveSettings({ jobSoftware: { webhook: 'https://jobs.example/hook' } });
  const tok = f.settings.jobSoftware.calendarToken;
  const ics = f.calendar(tok);
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /SUMMARY:Water heater repair or replacement: Dana/);
  assert.match(ics, /LOCATION:22 Oak Avenue/);
  assert.throws(() => f.calendar('wrong'), /Not found/);
  const { sid } = await talk(f, clock, ['The bathroom faucet is dripping.', '7 Rose Lane 90210', 'Kim', 'first one', 'no']);
  await f.ended(sid, {});
  const hook = sent.find((x) => x.channel === 'webhook');
  assert.equal(hook.url, 'https://jobs.example/hook');
  assert.equal(hook.payload.type, 'booking.created');
  assert.equal(hook.payload.booking.name, 'Kim');
  const bad = async (b, re) => { const r = await dashboard(f, 'POST', '/api/settings', b); assert.equal(r.status, 400); assert.match(r.data.error, re); };
  await bad({ services: [{ name: 'X', from: '500', to: '100' }] }, /lowest first/);
  await bad({ area: '9021' }, /5-digit/);
  await bad({ claude: { key: 'nope' } }, /sk-ant-/);
  await bad({ jobSoftware: { webhook: 'http://x.example' } }, /https/);
  await bad({ windows: [{ from: '11:00', to: '09:00' }] }, /start and an end/);
  await bad({ claude: { key: 'sk-ant-api03-abc_DEF-123' } }, /Choose the Claude model/);
  const ok = await dashboard(f, 'POST', '/api/settings', { claude: { key: 'sk-ant-api03-abc_DEF-123', model: 'claude-test-model' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.settings.claude.keySet, true);
  assert.ok(!JSON.stringify(ok.data).includes('sk-ant-api03'));
  // A practice call from the dashboard texts nobody and books nothing for real.
  const before = sent.length, bookings = f.data.bookings.filter((b) => b.status === 'booked').length;
  const t = await dashboard(f, 'POST', '/api/try/start', {});
  let r;
  for (const line of ['The drain is blocked', '3 Oak Street 90210', 'Pat', 'the first', 'no']) r = await dashboard(f, 'POST', '/api/try/say', { sid: t.data.trial, text: line });
  assert.equal(r.data.line.then, 'hangup');
  assert.equal(sent.length, before);
  assert.equal(f.data.bookings.filter((b) => b.status === 'booked').length, bookings);
});

test('with a Claude key: the request asks for the form only, and a refusal falls back to word matching', async () => {
  const { claudeUnderstander } = await import('../src/claude.js');
  const calls = [];
  let answer = { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ service: 'sv_heater', problem: 'tank leaking', urgent: false, address: '22 Oak Avenue', zip: '90210', name: null, yes: null, choice: null, asksPrice: false, wantsPerson: false, asksIfMachine: false, done: false }) }] };
  const client = { beta: { messages: { create: async (p) => { calls.push(p); return answer; } } } };
  const u = claudeUnderstander({ apiKey: 'sk-ant-x', model: 'claude-test-model', client });
  const services = [{ id: 'sv_heater', name: 'Water heater', words: [] }];
  const r = await u({ stage: 'problem', text: 'The tank in the garage is dripping, at 22 Oak Avenue 90210', services, urgentWords: ['burst'] });
  assert.equal(r.service, 'sv_heater');
  assert.equal(r.address, '22 Oak Avenue');
  assert.equal(calls[0].model, 'claude-test-model');
  assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01']);
  assert.equal(calls[0].fallbacks, 'default');
  assert.equal(calls[0].output_config.effort, 'low');
  assert.equal(calls[0].output_config.format.type, 'json_schema');
  answer = { stop_reason: 'refusal', content: [] };
  const logs = [];
  const u2 = claudeUnderstander({ apiKey: 'sk-ant-x', model: 'claude-test-model', client, log: (l, t) => logs.push(t) });
  const r2 = await u2({ stage: 'problem', text: 'A pipe burst in the kitchen', services, urgentWords: ['burst'] });
  assert.equal(r2.urgent, true);
  assert.match(logs[0], /simple word matching was used/);
});
