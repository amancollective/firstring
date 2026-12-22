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
export const blank = () => ({ service: null, problem: null, urgent: false, address: null, zip: null, name: null, yes: null, choice: null, asksPrice: false, wantsPerson: false, asksIfMachine: false, done: false });

/**
 * What the caller just said, given where the call is (stage), your services and the times on
 * offer. Returns the fields of blank().
 */
export function understand({ stage, text, services = [], offered = [], urgentWords = [] }) {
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
