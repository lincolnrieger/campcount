# CampCount

Camp and event operations: rosters, QR lanyards, activity and
meal scanning that keeps working with patchy signal, and close-out reports.

- Database: [`docs/database.md`](docs/database.md)
- Requirements: [`docs/requirements.md`](docs/requirements.md)
- Architecture and threat model: [`docs/architecture.md`](docs/architecture.md)
- Decisions: [`docs/discovery/decision-log.md`](docs/discovery/decision-log.md)
- Running an event, incidents, backup and restore: [`docs/operations.md`](docs/operations.md)
- Known limitations: [`docs/known-limitations.md`](docs/known-limitations.md)

## What works today

- Passwordless sign-in, event-scoped roles, staff assignment without
  privilege escalation, append-only audit log
- Events with per-event features and a draft → open → completed → archived
  lifecycle
- People added one at a time with Add person; only first name, last name (or initial), participant ID, role (participant or leader) and an optional weekend role (Catering, First Aid…) are kept
- Participant names and IDs encrypted in the database (AES-256-GCM)
- QR lanyards with typed backup codes, designed in the app (People › Design
  lanyards): front and back, text in six fonts, per-person details, colours,
  shapes, images and backgrounds, on a standard CR80 card (portrait or
  landscape) or a large 90 × 120 mm lanyard. Print as A4 sheets to cut out or
  as a card-sized PDF for card printers; both sides, fronts only or backs only.
  Each card shows the role word (Participant / Leader) in the role's colour
- Team events (Soccer, Basketball…): people make and join teams from their
  lanyard link or the sign-up kiosk, within team size limits
- Song requests: a Songs tab on everyone's camp page (participants and
  leaders) while the camp is taking requests. Programme › Song requests
  switches it on and off; the list stays there either way, to tick songs off
  as played or remove them. A DJ link lets the DJ do the same without an
  account (new link or turn off any time)
- Scanning for activities, meals and on-site, working offline, on personal
  phones or paired shared stations
- Leader roster: timed duties plus a weekend role for the whole camp. The
  roster shows who is on duty now and next at each station, a station-by-time
  timetable, each leader's shifts and leaders grouped by weekend role. Duties are
  also shown on each person's page and on their lanyard page
- Live dashboard, reconciliation, close-out, CSV exports, paper roll sheets
- Automatic retention purges

## Stack

One Cloudflare Worker serves both the API (Hono, `src/worker`) and the React
single-page app (`src/web`), backed by Cloudflare D1. Shared validation and
permission definitions live in `src/shared`. Migrations are plain SQL in
`migrations/`.

## Local development

Requires Node 22.

```sh
npm install
printf 'AUTH_SECRET=%s\nDATA_KEY=%s\n' "$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" "$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")" > .dev.vars
npm run db:migrate:local
node scripts/create-admin.mjs "Your Name" you@example.com > /tmp/admin.sql
npx wrangler d1 execute DB --local --env dev --file=/tmp/admin.sql
npm run dev
```

Open http://localhost:5173 and sign in. In development, sign-in emails are
printed to the terminal instead of being sent.

## Checks

```sh
npm run lint
npm run typecheck
npm test        # runs inside the Workers runtime against a real local D1
npm run build
```

## Data rules for contributors

- **Never commit real participant data.** CSV and Excel files are git-ignored.
  Test fixtures must be invented.
- Every API route must call `requirePermission` before touching data.
  Permissions are listed in `src/shared/permissions.ts`; the approved matrix
  is enforced by `test/roles.test.ts`.
- Audit `detail` must hold identifiers and counts only, never names or
  contact details.
- Don't log request bodies.

## Deploying

Production is the top-level config in `wrangler.jsonc`, so Cloudflare
Workers Builds deploys it on every merge to `main`.

In the Cloudflare dashboard, open Workers & Pages, then campcount, then
Settings:

- **Build configuration**
  - Build command: `npm run build`
  - Deploy command: `npm run deploy` (applies migrations, then deploys)
- **Variables and Secrets:** add two **secrets**, each 64 random hex
  characters, and keep a copy of both somewhere safe (a password manager):
  - `AUTH_SECRET` signs sign-in codes and encrypts card tokens.
  - `DATA_KEY` encrypts participant data (names and participant IDs). **If it's lost, that data can't be read
    again.** Never change it casually.
- **Email Service:** enable sending for the domain the `EMAIL_FROM` address
  uses, so sign-in codes can be emailed.
- **Domains:** attach `campcount.com` once the domain is on the account.
  Until then the app runs at the workers.dev address, and camps open at
  `/events/<id>` instead of their own address.

### Camp addresses (summercamp.campcount.com)

Each camp can have its own address. It shows only that camp, with its own
name, colour and logo. `campcount.com` itself is the admin console. One-time
setup, once `campcount.com` is on the Cloudflare account:

1. **DNS:** add a record for `*` (wildcard). Type `AAAA`, content `100::`,
   proxied (orange cloud).
2. **Workers route:** open Workers & Pages, then campcount, then Settings,
   then Domains & Routes. Add a route `*.campcount.com/*` for zone
   `campcount.com`.
3. **Certificate:** Cloudflare's Universal SSL covers `campcount.com` and
   `*.campcount.com`, so nothing else is needed.

`ROOT_DOMAIN` in `wrangler.jsonc` must match the domain: `campcount.com` in
production, `localhost` in development.

Then, in the admin console, set each camp's address under Camps, then the
camp. Sign-ins are separate per address: staff sign in at their camp's
address.

Locally, try a camp's address at `http://<address>.localhost:5173`.
Chrome and Firefox send `*.localhost` to your own computer.

To create the first administrator, run the SQL from
`scripts/create-admin.mjs` against the production database with
`npx wrangler d1 execute DB --remote --file=<file>`.
