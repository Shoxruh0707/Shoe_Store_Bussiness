# Admin Shoe Store Backend API

Backend-only inventory service built with Node.js, Express, and MySQL. Client applications belong in separate projects and communicate with this service through HTTPS JSON APIs.

For frontend or AI-agent integration, read the [complete API integration guide](docs/API-INTEGRATION-GUIDE.md). It covers all 25 application endpoints, authentication, permissions, request/response examples, and application workflows.

## Architecture

- `server.js`: REST API, session authentication, authorization, inventory and sales rules, and upload handling.
- `src/db.js`: MySQL connection pool.
- `src/db/migrations/`: canonical schema and versioned migration code.
- `scripts/migrate.js`: explicit migration status/apply command.
- `public/uploads/`: persistent product media served from `/uploads`.
- `docker-compose.yml`: MySQL, one-shot migrator, backend, and Caddy HTTPS proxy.
- `web-static/`: exported Ombor web app served by Caddy at the domain root; `/api` and `/uploads` continue to use the backend.

Application startup checks migration readiness and fails before listening when schema work is pending. It never changes the schema automatically.

## Local setup

Requirements: Node.js 22+ and MySQL 8+.

```powershell
npm.cmd ci
Copy-Item .env.example .env
```

Edit `.env` with local credentials. Configure the separate `MIGRATION_DB_*` values, then initialize or upgrade the selected database:

```powershell
npm.cmd run db:status
npm.cmd run db:migrate
npm.cmd run db:status
npm.cmd start
```

The API listens on `http://127.0.0.1:3000` by default. `GET /api/health` checks database connectivity.

### iPhone and browser app

The same mobile source is exported as a static website and served at `https://ombor.me`. It uses the backend's same-origin HTTP-only session cookie, so Safari can log in without exposing the session to JavaScript. The website supports product, inventory, sales, profile, and Telegram orders workflows. Product dictation uses the same Uzbek TinyASR model through WebAssembly; the first use downloads about 33 MB and caches it on the device for local transcription.

The current static export is checked into `web-static/` so the existing Docker Compose deployment can serve it without another service or a second domain. When updating the web client, run `npm run build:web` in the companion app's `mobile` directory, replace this directory's files with the generated `mobile/dist` contents, and commit the updated export. Then run `docker compose up -d --build` on the server. Safari users can open `https://ombor.me`; they can use **Share → Add to Home Screen** to launch it like an app.

For the Android Wi-Fi build, run `run-wifi.ps1` from the companion
`AdminShoeStoreApp` checkout. It starts this API on the PC's Wi-Fi address
on port 4173 and enables the download page for that LAN run.

### Telegram channel publishing

Apply database migration `0004-social-publishing`. Configure the one official bot in the backend's private `.env` (or equivalent deployment secrets):

```dotenv
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
TELEGRAM_PUBLISHING_ENABLED=false
```

Set `TELEGRAM_PUBLISHING_ENABLED=true` only when both official bot values are ready, then restart the backend. The worker uses long polling for private bot messages; the dedicated bot must not have an active webhook or another poller. Never send the token to a mobile client or commit it.

Store owners open Profile → Integrations / Telegram, add the bot as a posting administrator in their channel, enter its public username and open the one-time verification link from a Telegram account that administers that channel. After verification, enable auto-publishing. Channel IDs are unique across stores. A new article creates one transactional publishing job, and restocking an existing article does not create another. A job uses the store's original verified destination, never a subsequently connected channel.

The backend sends ordered photo albums and text asynchronously. Temporary API rejections use backoff, including Telegram's rate-limit delay. If a send may already have succeeded, it is held as failed with an uncertain result; the owner must check that the last attempted message or album is absent before retrying. Previously acknowledged parts are never sent again. Successful message IDs and failures are available in publication history.

Migration `0005-social-message-sync` records individual Telegram message receipts and pending edit revisions. Product and stock changes update the original messages. If the existing album has insufficient slots for the new photos, publishing history reports a warning. Failed edits can be retried from that history.

### Instagram publishing

Instagram Login uses one Ombor Instagram application. Apply migration `0006-instagram-accounts`, then configure the backend `.env`:

```dotenv
INSTAGRAM_PUBLISHING_ENABLED=false
META_APP_ID=
META_APP_SECRET=
META_REDIRECT_URI=https://ombor.me/api/integrations/instagram/callback
INSTAGRAM_API_BASE_URL=https://graph.instagram.com
INSTAGRAM_API_VERSION=v27.0
INSTAGRAM_TOKEN_ENCRYPTION_KEY=
INSTAGRAM_MEDIA_BASE_URL=https://ombor.me
```

Use the Instagram App ID and Instagram App Secret from Meta's Instagram Login setup. Register the exact HTTPS callback URL in the app dashboard, and configure `instagram_business_basic` and `instagram_business_content_publish`. Meta Advanced Access and App Review are required for accounts outside the app's own managed/test accounts. The token encryption key must be a persistent, private base64-encoded random 32-byte key; back it up separately from the database. The media origin must serve the same `/uploads/` images over public HTTPS. Enable publishing and restart after configuring the application.

Owners connect their professional accounts using Profile → Integrations / Instagram. Ombor retrieves account metadata and long-lived access tokens through the official Instagram Login flow and refreshes them before expiration. Owners can select inventory products and JPEG photos, edit generated captions, preview, publish, schedule and cancel queued posts, and inspect publication history. Automatic publishing of new articles is an account-level preference. Disconnect removes the encrypted token and cancels pending posts for that account. The previous single-store Facebook Login environment settings are retired; existing Telegram publishing remains independent.

## Authentication

`POST /api/auth/signup` creates an account and a new store, with owner membership:

```json
{"fname":"Shoxruh","lname":"Owner","email":"owner@example.com","password":"choose-a-strong-password","storeName":"My shoe store"}
```

Signup verifies the user's email with a one-time code before creating the account.
Phone number is optional and can be added later from Profile. Names must be 1-20
characters and passwords must be at least 8 characters and at most 72 UTF-8 bytes.
The verified signup response signs the user in with an HTTP-only session cookie.
The new account is not attached to a store until onboarding creates one.

In Swagger, execute signup first, then `GET /api/auth/me` or inventory endpoints.
For subsequent sessions use login below. Deploy this change by updating the server
checkout and running `docker compose up -d --build --no-deps backend`.

`POST /api/auth/login` accepts a verified email and password:

```json
{"email":"owner@example.com","password":"your-password"}
```

The backend verifies the existing bcrypt password hash and returns the user and active store. A successful response sets a signed, HTTP-only `session` cookie. Send that cookie on protected API requests. Invalid users and passwords share one generic `401` response. `GET /api/auth/me` reads the session and `POST /api/auth/signout` clears it.

Production requires authentication, a minimum 32-byte non-placeholder `SESSION_SECRET`, an HTTPS `PUBLIC_URL`, and secure cookies. Users need an active `store_users` membership for store-scoped inventory endpoints.

## API surface

### Swagger / interactive API documentation

Set these values in `.env`, then restart the backend (`npm.cmd start` locally,
or recreate the backend with Docker Compose):

```dotenv
SWAGGER_ENABLED=true
SWAGGER_USERNAME=your-docs-username
SWAGGER_PASSWORD=your-docs-password
```

Open [Swagger UI](http://127.0.0.1:3000/api/docs/) and enter those credentials
in the browser's login prompt. The same credentials protect `/api/openapi.json`
and the Swagger UI assets. They grant documentation access only.

To test protected endpoints, expand `POST /api/auth/login`, click **Try it out**,
enter an existing application's verified `email` and `password`, and click **Execute**.
Then execute `GET /api/auth/me` or another endpoint. Swagger runs on the API's
origin, so the browser automatically sends the HTTP-only session cookie; no
manual cookie entry in **Authorize** is needed. Store permissions still apply.
Use `POST /api/auth/signout` to end the application session.

Swagger is disabled by default. Enabling it without both documentation credentials
fails startup. Credentials stay on the server and are not embedded in the spec or UI.
In production use the HTTPS domain's `/api/docs/` URL. Docker Compose forwards the
same settings, and the existing Caddy `/api/*` proxy includes the documentation.
**Try it out executes real requests against the connected database.**

All application operations use `/api`; unknown routes return JSON 404 responses.

- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/signout`
- `GET /api/health`, `GET /api/meta`
- `GET|PUT /api/store`
- `GET|POST /api/products`
- `GET|PUT|DELETE /api/products/:id`
- product matching, price, pair inventory, box stock, stock-addition, sales, and sale-cancellation routes under `/api`
- temporary product media under `/api/uploads/temp`; persisted media under `/uploads`

The implementation enforces role and store scope on every protected operation. Landing cost visibility is restricted to owners and managers.

## Tests

```powershell
npm.cmd test
docker compose -f docker-compose.test.yml up -d --wait
$env:TEST_DB_HOST="127.0.0.1"
$env:TEST_DB_PORT="3307"
$env:TEST_DB_USER="root"
$env:TEST_DB_PASSWORD="isolated-test-only"
$env:TEST_DB_NAME="shoe_migration_test_local"
npm.cmd run test:integration
docker compose -f docker-compose.test.yml down
```

Integration tests create randomly suffixed disposable databases and drop only databases they created. They never fall back to application database credentials.

## Docker deployment

```bash
cp .env.production.example .env
# Replace every placeholder, then:
docker compose config --quiet
docker compose up -d mysql
docker compose run --rm --build migrate
docker compose up -d --build --remove-orphans
```

Caddy publishes ports 80 and 443 and proxies `/api/*` plus `/uploads/*` to the backend. MySQL and the backend remain on the private Compose network. Named volumes preserve `mysql_data`, `uploads`, `caddy_data`, and `caddy_config` across container replacement.

See [database migration operations](docs/backend-migration-operations.md) and [server deployment](docs/digitalocean-deployment.md) before a production rollout.
