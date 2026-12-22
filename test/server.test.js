import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../server.mjs';
import { NOW } from './helpers.js';
import { DEMO_SETTINGS } from '../src/sim.js';

const TOKEN = 'twilio-auth-token';
const sign = (url, params) => crypto.createHmac('sha1', TOKEN).update(url + Object.keys(params).sort().map((k) => k + params[k]).join('')).digest('base64');

test('a call through Twilio: signed webhooks, speech in, TwiML out, a summary text at the end', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'firstring-'));
  const sent = [];
  const sender = { text: async (s, m) => { sent.push(m); }, webhook: async () => {} };
  const server = await createServer({ env: { FIRSTRING_PASSWORD: 'correct horse', FIRSTRING_PUBLIC_URL: 'https://line.example' }, dataDir: dir, log: () => {}, now: () => NOW, sender });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (method, p, body, headers = {}) => {
    const form = typeof body === 'string';
    const res = await fetch(base + p, { method, redirect: 'manual', headers: { 'X-Firstring': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' } : {}), ...headers }, body: body ? (form ? body : JSON.stringify(body)) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data = text; try { data = JSON.parse(text); } catch { /* xml */ }
    return { status: res.status, data, headers: res.headers };
  };
  const twilio = (p, params) => call('POST', p, new URLSearchParams(params).toString(), { 'X-Twilio-Signature': sign(`https://line.example${p}`, params) });
  try {
    assert.equal((await call('GET', '/api/state')).status, 401);
    assert.equal((await call('POST', '/api/login', { password: 'correct horse' })).status, 200);
    const saved = await call('POST', '/api/settings', { ...DEMO_SETTINGS, twilio: { sid: 'AC' + 'a'.repeat(32), token: TOKEN, from: '+13105550100' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.data));
    assert.ok(!JSON.stringify(saved.data).includes(TOKEN));
    // Unsigned or wrongly signed requests are turned away.
    assert.equal((await call('POST', '/voice/incoming', new URLSearchParams({ CallSid: 'CA1', From: '+13105550123' }).toString())).status, 403);
    assert.equal((await call('POST', '/voice/incoming', new URLSearchParams({ CallSid: 'CA1', From: '+13105550123' }).toString(), { 'X-Twilio-Signature': 'bogus' })).status, 403);
    const hello = await twilio('/voice/incoming', { CallSid: 'CA1', From: '+13105550123' });
    assert.equal(hello.status, 200);
    assert.match(hello.headers.get('content-type'), /text\/xml/);
    assert.match(hello.data, /<Gather input="speech" action="https:\/\/line\.example\/voice\/heard"/);
    assert.match(hello.data, /You&apos;re speaking with an automated assistant/);
    let r;
    for (const said of ['Our water heater is leaking.', '22 Oak Avenue', '90210', 'Dana', 'The first one', 'No thanks']) r = await twilio('/voice/heard', { CallSid: 'CA1', SpeechResult: said, Confidence: '0.92' });
    assert.match(r.data, /Thanks for calling Ortiz Plumbing\. Goodbye\.<\/Say><Hangup\/>/);
    assert.equal(sent.length, 0);
    assert.equal((await twilio('/voice/status', { CallSid: 'CA1', CallStatus: 'completed', CallDuration: '74' })).status, 204);
    assert.equal(sent.length, 1);
    assert.match(sent[0].body, /^New booking: Water heater repair or replacement: Our water heater is leaking at 22 Oak Avenue, Thu 9 to 11 am\. Caller: Dana, \(310\) 555-0123\.$/);
    // An urgent call is put through with the caller's number; if missed, the caller hears so.
    await twilio('/voice/incoming', { CallSid: 'CA2', From: '+13105550124' });
    const urgent = await twilio('/voice/heard', { CallSid: 'CA2', SpeechResult: 'A pipe burst and there is water everywhere' });
    assert.match(urgent.data, /<Dial action="https:\/\/line\.example\/voice\/dialed" method="POST" timeout="20" answerOnBridge="true" callerId="\+13105550124">\+13105550142<\/Dial>/);
    const missed = await twilio('/voice/dialed', { CallSid: 'CA2', DialCallStatus: 'no-answer' });
    assert.match(missed.data, /Sorry, Marco couldn&apos;t pick up/);
    // The calendar feed.
    const st = (await call('GET', '/api/state')).data;
    const cal = await call('GET', new URL(st.calendarUrl).pathname);
    assert.equal(cal.status, 200);
    assert.match(cal.data, /SUMMARY:Water heater repair or replacement: Dana/);
    assert.equal((await call('GET', '/calendar/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.ics')).status, 404);
    assert.equal(st.calls[0].outcome, 'transferred');
    // The data file keeps the Twilio token encrypted.
    server.store.flush();
    assert.ok(!fs.readFileSync(path.join(dir, 'firstring.json'), 'utf8').includes(TOKEN));
    assert.equal((await call('GET', '/app/')).status, 200);
    assert.equal((await call('POST', '/api/settings', { business: 'x' }, { 'X-Firstring': '0' })).status, 403);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
