# Deadletter

An event-triggered automation agent that keeps working when everything around it fails. It receives signed webhooks, decides what each one needs, runs the steps, retries, and asks a person when it isn't sure.

**Live:** https://kaz004.github.io/deadletter-agent/

On the page you can break its services, forge a signature, send the same event three times and crash the worker. One number has to stay at zero: things done twice.

## What it handles

| Problem | What happens |
| --- | --- |
| A forged or old webhook | Refused with 401 (HMAC-SHA256, five-minute window) |
| The same event arrives again | Accepted once, ignored after that |
| A service fails | Retries with growing, randomised delays, up to 5 tries |
| A service asks for time | Waits as long as it asked |
| A service keeps failing | A circuit breaker leaves it alone for 12 seconds, then tries one call |
| A service did the work but the reply was lost | The retry carries the same key, so the service recognises it |
| The request itself is wrong | No retries. It goes straight to dead letters |
| The worker crashes | Restarts from its journal, at the last finished step |
| A message is unclear, or a refund is large | Waits for a person |

Dead letters can be sent again, edited first, or thrown away. Steps that already finished are not repeated.

## The agent part

Support messages are read by a naive Bayes text classifier, trained on 48 short examples in `js/triage.js`. Below 60% certainty it asks a person, and their answer becomes a new training example. There is no language model and no API key.

Refunds above ₹5,000 always need approval, however certain the classifier is.

## Files

| File | Job |
| --- | --- |
| `js/engine.js` | The engine. No DOM, no dependencies |
| `js/triage.js` | Text classifier |
| `js/signature.js` | Signing and checking webhooks |
| `js/clock.js` | A clock that tests can move forward by hand |
| `js/services.js` | Practice services for the page |
| `server.mjs` | The same engine as a real webhook receiver |

## Run it

```
npm start     # the page, on http://localhost:4180
npm test      # 18 tests
```

There is nothing to install and no build step. You need Node 22 or later.

### As a webhook server

```
WEBHOOK_SECRET=change-me node server.mjs
```

Sign the raw body and send it to `/hooks`:

```js
import { sign } from './js/signature.js';

const body = JSON.stringify({ id: 'evt_1', type: 'order.paid', data: { order: 'A1' } });
const signature = await sign('change-me', body, Math.floor(Date.now() / 1000));
await fetch('http://localhost:8787/hooks', { method: 'POST', body, headers: { 'x-signature': signature } });
```

| Variable | Meaning |
| --- | --- |
| `WEBHOOK_SECRET` | Required. The shared signing secret |
| `SERVICES_URL` | Steps are sent to `<SERVICES_URL>/<service>/<action>` with an `Idempotency-Key` header. Without it they are only logged |
| `PORT` | Default 8787 |
| `JOURNAL` | Default `data/journal.json` |

`GET /jobs` lists events. `POST /jobs/<id>/replay`, `/discard` and `/decide` act on them. These routes have no login, so the server listens on your own computer only.

## How it is tested

The engine never reads the time or creates a timer itself, so tests can play ten minutes of retries in milliseconds. One test crashes the worker six times in each of 15 seeded runs and checks that every event finishes and no step happens twice. Another starts the real server, kills the process in the middle of a job, starts it again and checks the result.

## Limits

- "Never twice" depends on services honouring the `Idempotency-Key` header. Most payment APIs do. Many email APIs don't.
- One worker and one journal file, rewritten on each change. That suits thousands of events, not millions. Use a database and a real queue beyond that.
- The page's customers and services are made up.

MIT licence.
