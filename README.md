<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/firstring-logo-on-dark.svg">
    <img src="assets/brand/firstring-logo.svg" alt="Firstring" width="240">
  </picture>
</p>

<p align="center"><b>A phone receptionist for trades.</b><br>For plumbing, HVAC and electrical businesses. Firstring answers your calls as an automated assistant, asks about the job, books it into a free arrival window, puts urgent calls through to you and texts you a summary of every call. It runs on your own Twilio number, and you host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/firstring/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#connect-your-phone">Connect your phone</a> ·
  <a href="#what-it-says-and-what-it-wont">What it says</a>
</p>

![Firstring's call list for a made-up plumbing company. Seven calls were answered in 7 days: four booked, one put through to the owner and one outside the area. The latest call, from Dana, booked a leaking water heater for Thursday 9 to 11 AM at 22 Oak Avenue.](docs/example.png)

## What it does

You're mid-job when the phone rings, and the caller tries the next company. Firstring answers instead:

1. **It answers in your company's name** and says straight away that it's an automated assistant.
2. **It asks about the job.** From what the caller says, it works out which of your services they need, and whether it's urgent.
3. **Urgent calls go to you.** Words you choose (burst, flooding, gas smell, no heat) or the word "emergency" put the call straight through to your mobile, with the caller's number showing. If you don't pick up, the caller hears that you'll call back, and you get a text.
4. **It books the job.** It asks for the address, the zip code (if you set the area you cover) and their name, then offers your next two free arrival windows, worked out from your days, hours, windows, crews and notice. It books the one they choose. Callers outside your area are told so politely.
5. **It only gives your prices.** Asked "how much?", it gives the range you set for that service and your call-out fee, and says the exact price is given on site. With no range set, it says that the price is given on site. It never says any other number.
6. **You get a text after every call:** "New booking: Water heater repair or replacement: our water heater is leaking at 22 Oak Avenue, Thu 9 to 11 am. Caller: Dana, (555) 014-2290." Hang-ups, messages and calls from outside your area are texted too.
7. **Bookings go where you work.** Subscribe to Firstring's calendar link in Google Calendar, Apple Calendar or Outlook, or have each booking posted to your job software (as a signed webhook, which works with Zapier and Make).

In the dashboard, **Calls** shows every call with what was said and what came of it, **Bookings** your upcoming jobs, and **Try a call** lets you play a caller and hear what Firstring would say, without booking or texting anything.

**Tested how.** Answering, the questions, booking into free windows (crews, notice, full days), prices, questions about whether it's a machine, urgent calls put through and missed, asking for a person in and out of hours, silence, callers outside the area, the summary text (once per call), the calendar feed, the webhook, practice calls, Claude's understanding (the request it sends, a refusal and a wrong answer) and Twilio's signatures and TwiML are tested in [test/](test/), with Twilio, Claude and texts captured instead of sent. **It hasn't been run on a real phone line yet.** Call it yourself many times before you forward real calls, and please [open an issue](https://github.com/amancollective/firstring/issues) with what you find. Speech recognition on a phone line makes mistakes, especially with street names, so Firstring texts you everything and you confirm the job with the caller.

[Try the demo](https://amancollective.github.io/firstring/app/). It runs the real code in your browser, with a made-up plumbing company and a day of calls. Open **Try a call** and say you've got a blocked drain, ask how much a water heater costs, or ask if it's a robot. Nothing is sent.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer.

```bash
git clone https://github.com/amancollective/firstring.git
cd firstring
npm ci
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer. The only package `npm ci` installs is the official Anthropic SDK, which is used only if you add a Claude key.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `FIRSTRING_PUBLIC_URL` to the address Render gives you (or your own domain). Your calls and bookings are kept on a disk, which needs one of Render's paid plans. Sign in with the `FIRSTRING_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t firstring .
docker run -d -p 8080:8080 -v firstring-data:/data \
  -e FIRSTRING_PASSWORD='choose-a-long-password' \
  -e FIRSTRING_PUBLIC_URL='https://line.yourbusiness.com' \
  firstring
```

It must be reachable on `https` from the internet, because Twilio sends your calls to it. Set `FIRSTRING_TRUST_PROXY=1` behind a proxy on another machine.

## Connect your phone

1. Get a phone number from [Twilio](https://www.twilio.com) with voice.
2. In the dashboard, under **Settings**, enter your Twilio account SID, auth token and number, and your own mobile.
3. In Twilio, set the number's **A call comes in** webhook to `https://<your Firstring>/voice/incoming` and **Call status changes** to `https://<your Firstring>/voice/status`.
4. Forward your business line to the Twilio number: when you're busy, when you don't answer, after hours, or always. Your phone company or VoIP provider can set this up; your customers keep calling the number they know.

Firstring checks Twilio's signature on every request, so nobody else can feed it calls. Twilio charges for the number, the minutes, speech recognition and the summary texts; see Twilio's pricing.

**Claude (optional).** Without a key, Firstring understands callers by matching words: the words you give for each service, street addresses, zip codes, names, "the first one", "Thursday at nine" and so on. Add a [Claude API key](https://platform.claude.com) under **Settings** and Claude reads what callers say instead, so it understands far more ways of saying things. Choose the model by pasting its model ID from [Anthropic's model list](https://platform.claude.com/docs/en/about-claude/models/overview); a faster model makes for shorter pauses on the line. Firstring asks it at low effort, with Anthropic's server-side fallback turned on so a declined request is retried on another model. If Claude can't be reached, word matching takes over for that answer. Each caller's words are sent to Anthropic's API; check that fits your privacy promises.

## What it says, and what it won't

- **It says it's an automated assistant**, at the start of every call and whenever it's asked. There's no setting to turn that off.
- **Every word comes from [src/core.js](src/core.js) and your settings.** Neither word matching nor Claude writes what's said; they only fill in the blanks (the job, the address, the time chosen). So it can't make up a price, a time, a promise or an answer it shouldn't give.
- **Prices** are only the ranges you set and your call-out fee.
- **Recording** is off unless you turn it on. When it's on, callers hear "This call is recorded" before recording starts, and recordings stay in your Twilio account. Some US states and other countries require every party's consent to record a call; check the law where you and your callers are.
- **What it doesn't do:** take payments, cancel or move bookings by phone, answer general questions, or text your customers. Firstring texts only you.

## Settings

| Setting | What it does |
| --- | --- |
| `FIRSTRING_PASSWORD` | Your dashboard password. Needed on any server. |
| `FIRSTRING_PUBLIC_URL` | The `https` address of Firstring. Needed for Twilio and the calendar link. |
| `FIRSTRING_SECRET` | Optional. Encrypts your Twilio token and Claude key, and signs sign-ins. Without it Firstring makes one and keeps it in the data folder. |
| `FIRSTRING_DATA_DIR` | Where everything is kept. Default `./data`. |
| `FIRSTRING_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

Your business, hours, arrival windows, crews, area, services, prices, urgent words, voice, recording, Twilio, Claude and job software are set in the dashboard.

**What's kept.** In the data folder, `firstring.json` holds your calls (with what was said), bookings and texts, with your Twilio token and Claude key encrypted. It's personal information about your callers, so keep the folder private and back it up.

## Making changes

```bash
npm test        # calls, bookings, urgent calls, prices and Twilio webhooks
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Firstring is made by **Aman Dudeja**. If you'd like it answering your calls, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Firstring is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's company, callers and prices are made up. Twilio, Claude and Anthropic are trademarks of their owners; Firstring isn't made by Twilio. The Firstring name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
