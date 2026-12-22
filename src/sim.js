// The demo: a made-up plumbing company and a day of calls, run through the same code as real
// calls, with simple word matching for understanding. Used by the in-browser demo, the tests and
// the screenshots. Nothing is sent and nobody here is real.

export const DEMO_NOW = Date.parse('2026-12-16T22:31:00Z'); // a Wednesday, 2:31 PM in Los Angeles
const T = (iso) => Date.parse(iso);

export const DEMO_SETTINGS = {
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

export async function demoSetup(f, clock) {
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
