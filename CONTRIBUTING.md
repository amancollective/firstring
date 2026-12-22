# Contributing to Firstring

Thanks for helping. Firstring talks to a business's customers on the phone, in that business's name. Changes that keep it honest with callers (it always says it is an automated assistant, and never quotes a price the owner didn't set) and simple to run are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. The only package is the official Anthropic SDK, used only when you add a Claude key to understand callers better.

```bash
npm ci          # installs the Anthropic SDK, used only if you add a Claude key
npm run dev     # the dashboard at http://localhost:8080
npm test        # calls, bookings, urgent calls, prices and Twilio webhooks
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: the dashboard, Twilio's call webhooks and the calendar feed. |
| `src/core.js` | How a call goes, free arrival windows, bookings, summaries and the dashboard's routes. |
| `src/understand.js` | Working out what a caller said by matching words. |
| `src/claude.js` | Working out what a caller said with Claude, when you add a key. |
| `src/voice.js` | The TwiML that tells Twilio what to say and do. |
| `src/sim.js` | A made-up plumbing company and a day of calls, for the demo and the tests. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests using Node's built-in test runner. |

## Guidelines

- **Every caller is told it's an automated assistant**, at the start, and again whenever they ask.
- **Every word it says comes from code and settings.** Understanding (by words or by Claude) only fills in blanks; it never writes replies, prices or times.
- **Only the owner's price ranges.** No other number is ever said.
- **Urgent means a person.** Emergencies go to the owner's phone when they turn that on.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
