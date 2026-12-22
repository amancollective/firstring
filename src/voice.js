// What Firstring tells Twilio to do on a call (TwiML), and starting a recording.
// Twilio turns the caller's speech into text (Gather with input="speech") and reads Firstring's
// replies aloud (Say). See Twilio's TwiML docs for Gather, Say, Dial and Hangup.
import { request } from './http.js';

export const xml = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const say = (a) => `<Say voice="${xml(a.voice)}" language="${xml(a.language)}">${xml(a.say)}</Say>`;
const doc = (inner) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

/** TwiML for what to do next: listen for an answer, put the call through, or hang up. */
export function twiml(a, { base = '', hints = [], callerId = '' } = {}) {
  if (a.then === 'gather') {
    return doc(`<Gather input="speech" action="${xml(`${base}/voice/heard`)}" method="POST" speechTimeout="auto" speechModel="phone_call" language="${xml(a.language)}" actionOnEmptyResult="true"${hints.length ? ` hints="${xml(hints.join(', ').slice(0, 900))}"` : ''}>${say(a)}</Gather><Redirect method="POST">${xml(`${base}/voice/heard`)}</Redirect>`);
  }
  if (a.then === 'dial') return doc(`${say(a)}<Dial action="${xml(`${base}/voice/dialed`)}" method="POST" timeout="20" answerOnBridge="true"${callerId ? ` callerId="${xml(callerId)}"` : ''}>${xml(a.dial)}</Dial>`);
  return doc(`${say(a)}<Hangup/>`);
}

/** Starts recording a call that's going on. Used only when you turn recording on, after the caller has been told. */
export async function startRecording({ sid, token }, callSid, callback, f = globalThis.fetch) {
  const form = new URLSearchParams({ RecordingStatusCallback: callback, RecordingStatusCallbackMethod: 'POST', RecordingChannels: 'dual' });
  return request(f, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls/${encodeURIComponent(callSid)}/Recordings.json`, {
    method: 'POST', headers: { Authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString(), label: 'Twilio', tries: 1,
    explain: (status, data) => (data?.message ? `Twilio said: ${data.message}` : ''),
  });
}
