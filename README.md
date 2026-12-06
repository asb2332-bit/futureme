# FutureMe

FutureMe is a digital time-capsule app. Signed-in users create a private poster with text, images, audio, and video, seal it until a future date, and reopen or edit their own capsules. Owners can also add email recipients, who receive a link when the capsule is sealed and when it unlocks.

## Iteration 2 submission

- **Working SaaS prototype:** <https://calm-shore-09946-2d1c172059b3.herokuapp.com/>
- **GitHub repository:** <https://github.com/asb2332-bit/futureme>
- **Cucumber user stories:** [`features/`](features/)
- **RSpec tests:** [`spec/`](spec/)

## Team members

| Name | UNI |
| --- | --- |
| Ibrahim | ia2629 |
| Amit | asb2332 |
| Sammy | sn3136 |
| Yiyao | yz5137 |

## What's new since Iteration 1

- Redesigned capsule-creation UI with a custom, draggable poster editor
- Ported the poster editor UI to React for a more responsive editing experience
- Google Drive media import
- Seal and unlock email notifications for recipients

## Features

- Email/password accounts and private capsule ownership
- Custom, draggable poster layouts with text, linked or uploaded images, audio, and video
- Google Drive media import when Google Picker credentials are configured
- Future unlock dates, owner editing, and recipient delivery links
- Seal and unlock email notifications for up to 20 recipients

## Requirements

- Ruby 3.3.8 and Bundler
- Node.js 22+ and npm
- Docker Desktop (for PostgreSQL)

## Run locally

```sh
git clone https://github.com/asb2332-bit/futureme.git
cd futureme
bundle install
npm ci
./scripts/dev
```

`./scripts/dev` starts PostgreSQL, builds the browser bundles, prepares the database, and runs Rails, the collaboration gateway, scheduled sealing, and notifications. Stop the app processes with Ctrl+C.

Open <http://localhost:3000>. The collaboration gateway listens on `127.0.0.1:3001` by default and uses the same PostgreSQL defaults as `config/database.yml` (`POSTGRES_PORT=5433`). The seal worker checks due capsules every 15 seconds.

In development, outgoing email is written to `tmp/mails` unless SMTP is configured below.

### Collaboration gateway

The Yjs gateway is a separate, single-instance process. Rails verifies its short-lived collaboration tokens. Connect local WebSocket clients to `ws://127.0.0.1:3001/collaboration` (production is reverse-proxied at `/collaboration`); the first frame must be the documented `auth` JSON frame. Tokens are sent only in that frame, never in the WebSocket URL.

### Automatic sealing

Production must run `bin/rails runner "DueCapsuleSealer.run"` as one worker process.

Production requires a reverse proxy that terminates TLS and forwards to loopback, plus these settings:

```dotenv
NODE_ENV=production
COLLABORATION_ORIGIN=https://your-futureme-domain.example
COLLABORATION_BIND_HOST=127.0.0.1
DATABASE_URL=postgres://...
COLLABORATION_VERIFY_URL=http://127.0.0.1:3000/api/collaboration/verify
```

`COLLABORATION_VERIFY_URL` must be exactly the Rails verification path with no query string or credentials. In a container deployment where Rails is not loopback, set `COLLABORATION_VERIFY_ORIGIN` to that private Rails origin so the gateway will not send tokens to an untrusted host.

The gateway refuses to start in production without an allowed origin or if configured to bind publicly. Limits can be tightened with `COLLABORATION_MAX_UPDATE_BYTES`, `COLLABORATION_MAX_STATE_BYTES`, `COLLABORATION_MAX_MESSAGE_BYTES`, `COLLABORATION_MAX_UPDATES_PER_WINDOW`, and `COLLABORATION_RATE_WINDOW_MS`.

Stop the local database when finished:

```sh
docker compose down
```

## Deploy to Heroku

Heroku exposes one public port. This app's `web` process starts Puma and the collaboration gateway locally, while `scripts/heroku-proxy.mjs` forwards normal requests to Puma and WebSocket requests at `/collaboration` to the gateway. The `worker` process runs both scheduled sealing and notifications.

```sh
heroku buildpacks:add heroku/nodejs --index 1 -a YOUR_APP
heroku config:set NODE_ENV=production \
  COLLABORATION_ORIGIN=https://YOUR_APP.herokuapp.com \
  COLLABORATION_BIND_HOST=127.0.0.1 \
  COLLABORATION_VERIFY_URL=http://127.0.0.1:3000/api/collaboration/verify \
  -a YOUR_APP
heroku ps:scale web=1 worker=1 -a YOUR_APP
git push heroku HEAD:main
```

Set the production Cloudinary and mail configuration listed below, plus `RAILS_MASTER_KEY`, `RAILS_SERVE_STATIC_FILES=1`, and `FUTUREME_PUBLIC_URL=https://YOUR_APP.herokuapp.com`. Add the Heroku URL to Google OAuth's authorized origins and redirect URIs.

## Optional integrations

Development uses local storage for uploads by default. Add these values to an uncommitted `.env` file to use Cloudinary and Google Drive import:

```dotenv
CLOUDINARY_CLOUD_NAME=your-cloud-name
CLOUDINARY_API_KEY=your-api-key
CLOUDINARY_API_SECRET=your-api-secret
GOOGLE_CLIENT_ID=your-google-client-id
GOOGLE_PICKER_API_KEY=your-google-picker-api-key
GOOGLE_CLOUD_PROJECT_NUMBER=your-google-project-number
```

Configure SMTP to send owner and recipient emails instead of writing them to `tmp/mails`:

```dotenv
FUTUREME_PUBLIC_URL=https://your-futureme-domain.example
FUTUREME_MAIL_FROM=verified-sender@example.com
FUTUREME_SMTP_HOST=smtp.example.com
FUTUREME_SMTP_PORT=587
FUTUREME_SMTP_USER=your-smtp-username
FUTUREME_SMTP_PASSWORD=your-smtp-password
```

In production, run `bin/rails capsules:notify_recipients` every minute. Capsule owners, accepted collaborators, and delivery recipients receive a seal confirmation, an advance reminder, and an unlock notice. Reminders are scheduled 24 hours before unlock, or one hour before unlock when there is less than a day’s notice. Capsules with less than an hour to go receive the seal and unlock notices. Delivery recipients can open the capsule through their signed link.

## Run tests

```sh
bundle exec rspec
bundle exec cucumber
```

## Product limits

- Each account can create up to **5 capsules**.
- A capsule can have up to **20 recipients**.
- Uploaded image, audio, and video files are limited to **2 MB total per capsule**.
