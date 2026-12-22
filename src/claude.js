// Understanding callers with Claude, when you add a Claude API key. Claude reads what the
// caller said and fills in the same blanks as src/understand.js: the service, whether it's
// urgent, the address, the name, which time they chose and so on. It never writes what
// Firstring says back; Firstring's own code does that from your settings, so Claude can't
// quote a price or offer a time you didn't set.
// Uses the official Anthropic SDK (@anthropic-ai/sdk), loaded only when a key is set.
import { blank, understand as byWords } from './understand.js';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['service', 'problem', 'urgent', 'address', 'zip', 'name', 'yes', 'choice', 'asksPrice', 'wantsPerson', 'asksIfMachine', 'done'],
  properties: {
    service: { type: ['string', 'null'], description: 'The id of the service the job needs, from the list, or null if unclear.' },
    problem: { type: ['string', 'null'], description: 'The problem in a few plain words, as the caller described it, or null.' },
    urgent: { type: 'boolean', description: 'True only if it is an emergency by the business rules given.' },
    address: { type: ['string', 'null'], description: 'The street address of the job exactly as said, or null if none was said.' },
    zip: { type: ['string', 'null'], description: 'A 5-digit zip code if one was said, else null.' },
    name: { type: ['string', 'null'], description: 'The caller\'s name if they gave it, else null.' },
    yes: { type: ['boolean', 'null'], description: 'True for yes, false for no, null if neither.' },
    choice: { type: ['integer', 'null'], description: 'The index (from 0) of the offered time they chose, or null.' },
    asksPrice: { type: 'boolean' },
    wantsPerson: { type: 'boolean', description: 'True if they ask to speak to a person or the owner.' },
    asksIfMachine: { type: 'boolean', description: 'True if they ask whether this is a machine, a robot, AI or a real person.' },
    done: { type: 'boolean', description: 'True if they say they have nothing else or say goodbye.' },
  },
};

const SYSTEM = `You read one thing a caller said to a trade business's phone line and fill in a form about it. You do not talk to the caller.
Fill in only what the caller actually said in their latest words, using the conversation for context. Never guess an address, zip code, name or time. Leave anything not said as null or false.
The business's services and emergency rules are given. Pick a service id only from the list.`;

/** Makes an understander that asks Claude (the model you chose), with the words version as the fallback. log(level, text) reports problems. */
export function claudeUnderstander({ apiKey, model, log = () => {}, timeoutMs = 6000, client = null }) {
  async function getClient() {
    if (!client) { const { default: Anthropic } = await import('@anthropic-ai/sdk'); client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 1 }); }
    return client;
  }
  return async function understand(input) {
    const { stage, text, services = [], offered = [], urgentWords = [], history = [] } = input;
    if (!String(text ?? '').trim()) return blank();
    try {
      const c = await getClient();
      const context = [
        `Stage of the call: ${stage}.`,
        `Services (id: name): ${services.map((s) => `${s.id}: ${s.name}`).join('; ') || 'none listed'}.`,
        `It is urgent if: ${urgentWords.join(', ')}, or the caller says it is an emergency.`,
        offered.length ? `Times offered, by index: ${offered.map((o, i) => `${i}: ${o.label}`).join('; ')}.` : '',
        history.length ? `Conversation so far:\n${history.slice(-8).map((h) => `${h.who === 'caller' ? 'Caller' : 'Line'}: ${h.text}`).join('\n')}` : '',
        `The caller's latest words:\n${text}`,
      ].filter(Boolean).join('\n\n');
      const msg = await c.beta.messages.create({
        model,
        max_tokens: 2000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: context }],
      });
      if (msg.stop_reason === 'refusal' || msg.stop_reason === 'max_tokens') throw new Error(`Claude stopped (${msg.stop_reason})`);
      const textBlock = msg.content.find((b) => b.type === 'text');
      const out = { ...blank(), ...JSON.parse(textBlock?.text ?? '{}') };
      if (out.service && !services.some((s) => s.id === out.service)) out.service = null;
      if (out.choice !== null && !(Number.isInteger(out.choice) && out.choice >= 0 && out.choice < offered.length)) out.choice = null;
      if (out.zip && !/^\d{5}$/.test(out.zip)) out.zip = null;
      // Words that the business set as urgent count, whatever Claude thought.
      const words = byWords(input);
      out.urgent = out.urgent || words.urgent;
      return out;
    } catch (e) {
      log('warn', `Claude couldn't be reached for one answer, so simple word matching was used: ${e.message}`);
      return byWords(input);
    }
  };
}
