/* Firstring's dashboard: calls and what was said, bookings, a practice call you play yourself,
   services and prices, and settings. On GitHub Pages (or with #demo) it runs a demo: the same
   code, with a made-up plumbing company and a day of calls, kept in this tab. Nothing is sent. */
(function () {
  'use strict';
  var E = window.FirstringEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('firstring-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('firstring-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, CLOCK = null;
  var ui = { busy: false, trial: null, trialTurns: [], filter: 'all' };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function check(label, input) { return el('label', { class: 'check' }, [input, label]); }
  function find(list, id) { return S[list].find(function (x) { return x.id === id; }); }
  function units(c) { return c ? (c / 100).toFixed(c % 100 ? 2 : 0) : ''; }
  function when(iso) { var d = new Date(iso); return d.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: S.settings.tz }); }
  function dayLabel(d) { var t = new Date(d + 'T12:00:00Z'); return (d === S.today ? 'Today, ' : '') + t.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }); }
  function secs(n) { return n == null ? '' : n < 60 ? n + 's' : Math.floor(n / 60) + 'm ' + (n % 60) + 's'; }
  function outcome(c) { return el('span', { class: 'st ' + c.outcome, text: c.test ? 'Practice' : c.outcomeLabel }); }
  function copy(text) { navigator.clipboard.writeText(text).then(function () { toast('Copied.'); }, function () { toast('Your browser didn\'t allow copying. Select it instead.'); }); }

  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await E.core.dashboard(D, method, path, body || {});
      if (!r) r = { status: 404, data: { error: 'Not found.' } };
      r = JSON.parse(JSON.stringify(r));
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Firstring': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.data.calls && r.data.bookings) S = r.data;
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); var msg = typeof done === 'function' ? done(r) : done || r.message; if (msg) toast(msg); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }
  async function demoSetup() {
    CLOCK = { t: E.sim.DEMO_NOW };
    D = await E.core.Firstring.create({ store: new E.store.Store({ now: function () { return CLOCK.t; } }), now: function () { return CLOCK.t; }, secret: 'demo-secret', publicUrl: 'https://line.ortizplumbing.example', demo: true });
    await E.sim.demoSetup(D, CLOCK);
    S = D.state();
  }

  function route() { var h = location.hash.replace(/^#\/?/, ''); var q = h.split('?'); return { parts: (q[0] || 'calls').split('/'), query: new URLSearchParams(q[1] || '') }; }
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var r = route(), v = r.parts;
    var nav = { call: 'calls' }[v[0]] || v[0];
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === nav); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    var page;
    if (v[0] === 'call' && find('calls', v[1])) page = callPage(find('calls', v[1]));
    else if (v[0] === 'bookings') page = bookingsPage();
    else if (v[0] === 'try') page = tryPage();
    else if (v[0] === 'services') page = servicesPage();
    else if (v[0] === 'settings') page = settingsPage();
    else if (v[0] === 'logs') page = logsPage();
    else page = callsPage();
    main.appendChild(page);
    if (keep && $(keep)) $(keep).focus();
  }

  /* ------------------------------------------------------------ calls */
  function callRow(c) {
    var what = c.booking ? 'Booked ' + c.booking.when + (c.booking.address ? ', ' + c.booking.address : '') : c.note ? '"' + c.note + '"' : c.zip && c.outcome === 'outside' ? 'Zip ' + c.zip : '';
    return el('a', { class: 'callrow ' + c.outcome, href: '#/call/' + c.id }, [
      el('span', { class: 't', text: when(c.at) }),
      el('span', { class: 'who' }, [el('b', { text: (c.name ? c.name + ' · ' : '') + c.fromNice }), el('span', { class: 'meta', text: [c.service, c.problem].filter(Boolean).join(': ') || 'No details' })]),
      el('span', { class: 'what' }, [el('span', { class: 'tags' }, [c.urgent ? el('span', { class: 'badge bad', text: 'Urgent' }) : null, outcome(c)]), what ? el('span', { class: 'meta', text: what }) : null]),
    ]);
  }
  function callsPage() {
    var list = S.calls.filter(function (c) { return !c.test && (ui.filter === 'all' || c.outcome === ui.filter); });
    var tabs = [['all', 'All'], ['booked', 'Booked'], ['transferred', 'Put through'], ['message', 'Messages'], ['hung-up', 'Hung up'], ['outside', 'Outside area']];
    return el('div', {}, [
      head('Calls', [el('a', { class: 'btn', href: '#/try', text: 'Try a call' })]),
      el('div', { class: 'stats' }, [
        el('div', { class: 'stat' }, [el('b', { text: String(S.week.calls) }), el('span', { text: 'calls answered in 7 days' })]),
        el('div', { class: 'stat' }, [el('b', { text: String(S.week.booked) }), el('span', { text: 'booked' })]),
        el('div', { class: 'stat' }, [el('b', { text: String(S.week.transferred) }), el('span', { text: 'put through to you' })]),
        el('div', { class: 'stat' }, [el('b', { text: String(S.week.afterHours) }), el('span', { text: 'outside your hours' })]),
      ]),
      el('div', { class: 'tabs', role: 'group', 'aria-label': 'Show' }, tabs.map(function (t) { return el('button', { type: 'button', class: ui.filter === t[0] ? 'on' : '', 'aria-pressed': ui.filter === t[0] ? 'true' : 'false', text: t[1], onclick: function () { ui.filter = t[0]; render(); } }); })),
      list.length ? el('div', {}, list.map(callRow)) : el('p', { class: 'card meta', text: S.calls.length ? 'No calls like that yet.' : 'No calls yet. Forward your phone to your Twilio number, or try a call yourself.' }),
    ]);
  }
  function transcript(turns) {
    return el('div', { class: 'chat' }, turns.map(function (t) { return el('div', { class: 'bubble ' + t.who }, [el('span', { class: 'by', text: t.who === 'caller' ? 'Caller' : 'Firstring' }), el('p', { text: t.text || '(nothing heard)' })]); }));
  }
  function callPage(c) {
    return el('div', {}, [head((c.name || c.fromNice) + ', ' + when(c.at), [c.fromNice !== 'Number withheld' ? el('a', { class: 'btn primary', href: 'tel:' + c.from, text: 'Call back' }) : null]),
      el('div', { class: 'card' }, [el('div', { class: 'row' }, [el('div', { class: 'tags' }, [outcome(c), c.urgent ? el('span', { class: 'badge bad', text: 'Urgent' }) : null, c.missedTransfer ? el('span', { class: 'badge bad', text: 'You missed it' }) : null]), el('span', { class: 'meta', text: (c.seconds != null ? secs(c.seconds) + ' · ' : '') + c.fromNice })]),
        c.summary ? el('p', { class: 'summary', text: c.summary }) : null,
        c.booking ? el('p', {}, [el('a', { href: '#/bookings', text: 'Booked ' + c.booking.window + ' on ' + dayLabel(c.booking.date).replace('Today, ', '') })]) : null,
        c.recording ? el('p', { class: 'meta', text: 'Recorded (' + secs(c.recording.seconds) + '). Play it in your Twilio console under Monitor, Recordings: ' + c.recording.sid }) : null]),
      el('div', { class: 'card' }, [el('h2', { text: 'What was said' }), transcript(c.turns)]),
    ]);
  }

  /* ------------------------------------------------------------ bookings */
  function bookingsPage() {
    var up = S.bookings.filter(function (b) { return b.date >= S.today && b.status !== 'canceled'; }), past = S.bookings.filter(function (b) { return b.date < S.today || b.status === 'canceled'; }).reverse();
    var days = {};
    up.forEach(function (b) { (days[b.date] = days[b.date] || []).push(b); });
    var f = { date: el('input', { id: 'bk-date', type: 'date', value: S.today }), from: el('select', { id: 'bk-window' }, S.settings.windows.map(function (w) { return el('option', { value: w.from, text: w.from + ' to ' + w.to }); })), name: el('input', { id: 'bk-name' }), phone: el('input', { id: 'bk-phone', type: 'tel' }), service: el('input', { id: 'bk-service' }), address: el('input', { id: 'bk-address' }) };
    return el('div', {}, [head('Bookings', S.calendarUrl ? [el('button', { class: 'btn', type: 'button', text: 'Copy calendar link', onclick: function () { copy(S.calendarUrl); } })] : []),
      el('p', { class: 'meta', text: 'Next free: ' + (S.free.slice(0, 3).map(function (w) { return w.label; }).join(', ') || 'nothing in the next ' + S.settings.horizonDays + ' days') + '.' }),
      Object.keys(days).length ? el('div', { class: 'days' }, Object.keys(days).sort().map(function (d) { return el('section', { class: 'day' + (d === S.today ? ' today' : '') }, [el('h2', { text: dayLabel(d) }), el('div', {}, days[d].map(bookingRow))]); })) : el('p', { class: 'card meta', text: 'Nothing booked yet.' }),
      el('form', { class: 'card stack wide', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/bookings', { date: f.date.value, from: f.from.value, name: f.name.value, phone: f.phone.value, service: f.service.value, address: f.address.value }); } }, [el('h2', { text: 'Add a booking' }), el('p', { class: 'meta', text: 'For jobs booked another way, so Firstring doesn\'t offer that window.' }), el('div', { class: 'inline' }, [field('Day', f.date), field('Window', f.from)]), el('div', { class: 'two-col' }, [field('Name', f.name), field('Phone', f.phone)]), el('div', { class: 'two-col' }, [field('Job', f.service), field('Address', f.address)]), el('div', {}, [el('button', { class: 'btn', type: 'submit', text: 'Add booking' })])]),
      past.length ? el('details', { class: 'card' }, [el('summary', { text: 'Earlier and cancelled (' + past.length + ')' }), el('div', {}, past.map(bookingRow))]) : null,
    ]);
  }
  function bookingRow(b) {
    var set = function (status) { return function () { act('POST', '/api/bookings/' + b.id, { status: status }); }; };
    return el('div', { class: 'job ' + b.status }, [el('span', { class: 't', text: b.window }), el('span', { class: 'who' }, [el('b', { text: b.service + (b.name ? ' · ' + b.name : '') }), el('span', { class: 'meta', text: [b.problem, b.address, b.phoneNice].filter(Boolean).join(' · ') })]),
      el('span', { class: 'tags' }, [b.urgent ? el('span', { class: 'badge bad', text: 'Urgent' }) : null, b.status === 'booked' ? el('button', { class: 'btn small', type: 'button', text: 'Done', onclick: set('done') }) : el('span', { class: 'st ' + b.status, text: b.status === 'done' ? 'Done' : 'Cancelled' }), b.status === 'booked' ? el('button', { class: 'btn small danger', type: 'button', text: 'Cancel', onclick: function () { if (confirm('Cancel this booking? Firstring doesn\'t tell the caller; give them a call.')) set('canceled')(); } }) : null])]);
  }

  /* ------------------------------------------------------------ try a call */
  function tryPage() {
    var say = el('input', { id: 'try-say', placeholder: 'Type what a caller would say, and press Enter', autocomplete: 'off' });
    var live = ui.trial && ui.trialLive;
    return el('div', {}, [head('Try a call', [el('button', { class: 'btn ' + (live ? '' : 'primary'), type: 'button', text: live ? 'Start over' : 'Start a call', onclick: function () { act('POST', '/api/try/start', {}, function (r) { ui.trial = r.trial; ui.trialLive = true; ui.trialTurns = [{ who: 'line', text: r.line.say }]; return ''; }).then(function () { if ($('try-say')) $('try-say').focus(); }); } })]),
      el('p', { class: 'meta', text: 'You play the caller. Firstring answers as it would on the phone, with your services, prices, area and free times. Nothing is booked and nobody is texted.' + (S.smart ? ' Callers are understood by Claude.' : ' Callers are understood by word matching; add a Claude key under Settings to understand far more ways of saying things.') }),
      el('div', { class: 'card phone' }, [ui.trialTurns.length ? transcript(ui.trialTurns) : el('p', { class: 'meta', text: 'Press Start a call. Try "My kitchen drain is blocked", "How much is a new water heater?", "Is this a robot?" or "A pipe burst".' }),
        live ? el('form', { class: 'say', onsubmit: function (e) { e.preventDefault(); var text = say.value; ui.trialTurns.push({ who: 'caller', text: text }); act('POST', '/api/try/say', { sid: ui.trial, text: text }, function (r) { ui.trialTurns.push({ who: 'line', text: r.line.say }); if (r.line.then === 'dial') { ui.trialTurns.push({ who: 'note', text: 'Firstring would now put the call through to ' + (S.settings.ownerPhone || 'you') + '.' }); ui.trialLive = false; } if (r.line.then === 'hangup') { ui.trialTurns.push({ who: 'note', text: 'Call ended. This is what you\'d be texted: ' + (find('calls', S.calls[0].id).summary || '') }); ui.trialLive = false; } return ''; }).then(function () { if ($('try-say')) $('try-say').focus(); }); } }, [say, el('button', { class: 'btn primary', type: 'submit', text: 'Say' })]) : null]),
    ]);
  }

  /* ------------------------------------------------------------ services and settings */
  function servicesPage() {
    var rows = S.settings.services.map(function (x) { return { id: x.id, name: el('input', { value: x.name, 'aria-label': 'Service' }), words: el('input', { value: x.words.join(', '), 'aria-label': 'Words callers use' }), from: el('input', { value: units(x.from), class: 'w90', 'aria-label': 'From' }), to: el('input', { value: units(x.to), class: 'w90', 'aria-label': 'To' }), keep: el('input', { type: 'checkbox', checked: true, 'aria-label': 'Keep' }) }; });
    var add = { id: '', name: el('input', { id: 'sv-new', placeholder: 'e.g. Sewer camera inspection', 'aria-label': 'Service' }), words: el('input', { placeholder: 'camera, sewer line', 'aria-label': 'Words callers use' }), from: el('input', { class: 'w90', 'aria-label': 'From' }), to: el('input', { class: 'w90', 'aria-label': 'To' }), keep: { checked: true } };
    var f = { callout: el('input', { id: 'sv-callout', class: 'w90', value: units(S.settings.callout) }), note: el('input', { id: 'sv-note', value: S.settings.priceNote }) };
    var save = function (e) { e.preventDefault(); act('POST', '/api/settings', { services: rows.concat(add.name.value.trim() ? [add] : []).filter(function (r) { return r.keep.checked; }).map(function (r) { return { id: r.id || undefined, name: r.name.value, words: r.words.value, from: r.from.value, to: r.to.value }; }), callout: f.callout.value, priceNote: f.note.value }); };
    return el('form', { onsubmit: save }, [head('Services and prices', [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      el('div', { class: 'card' }, [el('p', { class: 'meta', text: 'What you do, the words callers use for it, and the price range Firstring may give. Leave a range empty and Firstring says the price is given on site. It never gives any other number.' }),
        el('div', { class: 'table-wrap' }, [el('table', { class: 'svc' }, [el('thead', {}, [el('tr', {}, ['Service', 'Words callers use', 'From (' + S.settings.currency + ')', 'To', 'Keep'].map(function (x) { return el('th', { text: x }); }))]), el('tbody', {}, rows.concat([add]).map(function (r) { return el('tr', {}, [el('td', {}, [r.name]), el('td', {}, [r.words]), el('td', {}, [r.from]), el('td', {}, [r.to]), el('td', {}, [r.keep.nodeType ? r.keep : el('span', { class: 'meta', text: 'New' })])]); }))])])]),
      el('div', { class: 'card stack wide' }, [el('div', { class: 'inline' }, [field('Call-out fee (' + S.settings.currency + ')', f.callout, 'Said with any price')]), field('What it adds after a price', f.note)]),
    ]);
  }
  function settingsPage() {
    var s = S.settings, h = s.hours;
    var inp = function (id, v, extra) { return el('input', Object.assign({ id: id, value: v == null ? '' : String(v) }, extra || {})); };
    var dayBoxes = DAYS.map(function (n, i) { return el('input', { type: 'checkbox', 'data-day': String(i), checked: h.days.indexOf(i) >= 0 }); });
    var wins = [0, 1, 2, 3, 4, 5].map(function (i) { var w = s.windows[i] || {}; return { from: inp('w-from-' + i, w.from, { type: 'time', 'aria-label': 'Window ' + (i + 1) + ' from' }), to: inp('w-to-' + i, w.to, { type: 'time', 'aria-label': 'Window ' + (i + 1) + ' to' }) }; });
    var f = { business: inp('s-business', s.business), owner: inp('s-owner', s.owner), ownerPhone: inp('s-owner-phone', s.ownerPhone, { type: 'tel' }), tz: inp('s-tz', s.tz), currency: inp('s-currency', s.currency, { class: 'w90' }), from: inp('s-from', h.from, { type: 'time' }), to: inp('s-to', h.to, { type: 'time' }), crews: inp('s-crews', s.crews, { type: 'number', min: 1, class: 'w90' }), notice: inp('s-notice', s.noticeHours, { type: 'number', class: 'w90' }), horizon: inp('s-horizon', s.horizonDays, { type: 'number', class: 'w90' }),
      area: el('textarea', { id: 's-area', rows: 2, value: s.area.join(', ') }), outside: inp('s-outside', s.outsideArea), words: el('textarea', { id: 's-urgent', rows: 2, value: s.urgent.words.join(', ') }), forward: el('input', { type: 'checkbox', id: 's-forward', checked: s.urgent.forward }), voice: inp('s-voice', s.voice), recording: el('input', { type: 'checkbox', id: 's-recording', checked: s.recording }),
      tSid: inp('s-t-sid', s.twilio.sid), tToken: el('input', { id: 's-t-token', type: 'password', autocomplete: 'off', placeholder: s.twilio.tokenSet ? 'Saved. Paste a new one to change it.' : '' }), tFrom: inp('s-t-from', s.twilio.from), cKey: el('input', { id: 's-c-key', type: 'password', autocomplete: 'off', placeholder: s.claude.keySet ? 'Saved. Paste a new one to change it.' : 'sk-ant-…' }), cModel: inp('s-c-model', s.claude.model, { placeholder: 'claude-…' }), hook: inp('s-hook', s.jobSoftware.webhook, { placeholder: 'https://' }) };
    var save = function (e) { e.preventDefault(); act('POST', '/api/settings', { business: f.business.value, owner: f.owner.value, ownerPhone: f.ownerPhone.value, tz: f.tz.value, currency: f.currency.value.toUpperCase(), hours: { days: dayBoxes.filter(function (b) { return b.checked; }).map(function (b) { return Number(b.getAttribute('data-day')); }), from: f.from.value, to: f.to.value }, windows: wins.map(function (w) { return { from: w.from.value, to: w.to.value }; }), crews: f.crews.value, noticeHours: f.notice.value, horizonDays: f.horizon.value, area: f.area.value, outsideArea: f.outside.value, urgent: { words: f.words.value, forward: f.forward.checked }, voice: f.voice.value, recording: f.recording.checked, twilio: DEMO ? undefined : { sid: f.tSid.value, token: f.tToken.value, from: f.tFrom.value }, claude: DEMO ? undefined : { key: f.cKey.value, model: f.cModel.value }, jobSoftware: DEMO ? undefined : { webhook: f.hook.value } }); };
    var base = S.publicUrl || 'https://your-firstring';
    return el('form', { onsubmit: save }, [head('Settings', [el('button', { class: 'btn primary', type: 'submit', text: 'Save' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Your business' }), el('div', { class: 'two-col' }, [field('Business name', f.business, 'How Firstring answers'), field('Your name', f.owner, 'Callers hear your first name')]), el('div', { class: 'two-col' }, [field('Your mobile', f.ownerPhone, 'Urgent calls ring here, and summaries are texted here'), field('Time zone', f.tz)])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Hours and bookings' }), el('div', {}, [el('b', { class: 'lbl', text: 'Working days' }), el('div', { class: 'days-pick' }, DAYS.map(function (n, i) { return check(n, dayBoxes[i]); }))]), el('div', { class: 'inline' }, [field('Open from', f.from), field('Until', f.to)]), el('div', {}, [el('b', { class: 'lbl', text: 'Arrival windows Firstring offers' }), el('div', { class: 'wins' }, wins.map(function (w) { return el('div', { class: 'inline' }, [w.from, el('span', { text: 'to' }), w.to]); }))]), el('div', { class: 'inline' }, [field('Crews (jobs per window)', f.crews), field('Notice (hours)', f.notice), field('Book up to (days)', f.horizon)])]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Area' }), field('Zip codes you cover', f.area, 'Separated by commas. Leave empty to take any address'), field('What callers outside it hear', f.outside)]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Urgent calls' }), check('Put urgent calls straight through to my mobile', f.forward), field('Words that make a call urgent', f.words, 'Separated by commas. "Emergency" always counts')]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'On the call' }), field('Voice', f.voice, 'A Twilio voice, such as Polly.Joanna-Neural or Polly.Matthew-Neural'), check('Record calls (callers are told at the start)', f.recording), el('p', { class: 'meta', text: 'Every caller hears that they\'re talking to an automated assistant. Some states require every caller\'s consent to record; check the law where you and your callers are before turning recording on.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Twilio' }), DEMO ? el('p', { class: 'note', text: 'In the demo, nothing is sent.' }) : null, el('div', { class: 'two-col' }, [field('Account SID', f.tSid), field('Auth token', f.tToken)]), field('Your Twilio number', f.tFrom), el('p', { class: 'meta', text: 'In Twilio, set the number\'s "A call comes in" webhook to ' + base + '/voice/incoming and "Call status changes" to ' + base + '/voice/status. Then forward your business line to it when busy, unanswered or after hours.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Understanding callers (Claude)' }), el('div', { class: 'two-col' }, [field('Claude API key', f.cKey), field('Model ID', f.cModel, 'Copied from Anthropic\'s model list')]), el('p', { class: 'meta', text: 'Optional. With a key, Claude reads what callers say so Firstring understands far more ways of saying things. Claude only fills in the blanks (the job, the address, the time they chose); every word Firstring says still comes from your settings. Without a key, word matching is used. Each caller\'s words are sent to Anthropic\'s API.' })]),
      el('div', { class: 'card stack wide' }, [el('h2', { text: 'Your calendar and job software' }), S.calendarUrl ? el('div', { class: 'linkbox' }, [el('code', { text: S.calendarUrl }), el('button', { class: 'btn small', type: 'button', text: 'Copy', onclick: function () { copy(S.calendarUrl); } })]) : null, el('p', { class: 'meta', text: 'Subscribe to this link in Google Calendar, Apple Calendar or Outlook to see bookings there. Anyone with the link can see them, so keep it private.' }), field('Send new bookings to (webhook)', f.hook, 'Optional. Firstring posts each booking as JSON, signed with X-Firstring-Signature, for Zapier, Make or your job software')]),
    ]);
  }
  function logsPage() {
    var ago = function (iso) { var s = Math.round((S.now - Date.parse(iso)) / 1000); return s < 3600 ? Math.max(1, Math.round(s / 60)) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };
    return el('div', {}, [head('Logs'),
      el('div', { class: 'card' }, [el('h2', { text: 'Texts to you' }), S.messages.length ? el('table', {}, [el('tbody', {}, S.messages.slice(0, 100).map(function (m) { return el('tr', {}, [el('td', { class: 'meta', text: ago(m.at) }), el('td', { text: m.text }), el('td', { class: m.status === 'failed' ? 'bad-text' : 'meta', text: m.status === 'failed' ? 'Failed: ' + m.error : 'Sent' })]); }))]) : el('p', { class: 'meta', text: 'None yet.' })]),
      el('div', { class: 'card table-wrap' }, [S.logs.length ? el('table', {}, [el('tbody', {}, S.logs.map(function (l) { return el('tr', {}, [el('td', { class: 'meta', text: ago(l.at) }), el('td', { class: l.level === 'warn' ? 'bad-text' : '', text: l.text })]); }))]) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  function showLogin() { $('shell').hidden = true; $('login').hidden = false; $('login-password').focus(); }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Firstring': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { render(); $('main').focus(); });
  async function start() {
    try { if (DEMO) await demoSetup(); else await call('GET', '/api/state'); render(); } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
