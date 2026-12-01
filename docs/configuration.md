# Configuration

Passky Server is configured with environment variables. Copy [.env.example](../.env.example) to `.env`, or run `installer.sh` / `installerGUI.sh` to generate it. The Docker Compose files pass every supported variable from `.env` into the container.

## Database

`DATABASE_URL` takes precedence when it is set and accepts any Bun SQL connection string:

```dotenv
DATABASE_URL=sqlite:///app/databases/passky.db
DATABASE_URL=mysql://passky:secret@database:3306/passky
DATABASE_URL=postgresql://passky:secret@database:5432/passky
```

MariaDB uses a `mysql://` URL. When `DATABASE_URL` is empty, `DATABASE_ENGINE` (`sqlite` or `mysql`), `DATABASE_FILE`, and the `MYSQL_*` variables are used. Set `MYSQL_SSL=true` for providers that require TLS. `MYSQL_SSL_CA` points to the CA bundle used to verify the server.

SQLite databases are stored in `databases/` inside the working directory (`/app/databases` in Docker), which is created when missing. Containers started with a `docker-compose.yml` from Passky 8 mount the volume at `/var/www/html/databases`. Passky detects that location and keeps using it.

On startup Passky runs only additive `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` statements. It never rewrites or deletes existing tables. If the database rejects these statements (for example PlanetScale with safe migrations enabled), startup continues as long as the tables already exist.

`MYSQL_CACHE_MODE` controls how long `getInfo` caches the user and password counts. Values `0` and `1` cache them for one minute, and `2` or higher for twelve hours. Use `2` for databases billed by rows read.

## Reverse proxies and client IPs

Sign-in tokens and rate limits are bound to the client IP, so Passky must see the real visitor address.

If clients connect to Passky directly, set `TRUSTED_PROXIES=none`. If a reverse proxy runs in Docker or on the same LAN, leave `TRUSTED_PROXIES` empty, because loopback and private networks are trusted by default. For any other proxy, set `TRUSTED_PROXIES` to a comma-separated list of proxy IP addresses or CIDR ranges.

From trusted proxies Passky reads the `CF-Connecting-IP` header first, then `X-Real-IP`, then `X-Forwarded-For`.

### BurrowGate

With [BurrowGate](https://burrowgate.org/), set `BURROWGATE_ORIGIN_SECRET` to the site's origin signing secret from BurrowGate's site editor. Passky then rejects every request that BurrowGate did not sign with legacy error `999`. The client IP is taken from the signed `X-BurrowGate-Client-IP` header, and all forwarded IP headers are ignored. `/health` and `/metrics` stay reachable without a signature, so local health checks and metric scrapers keep working.

If Cloudflare sits in front of BurrowGate, configure BurrowGate to trust Cloudflare so the signed IP is the visitor's address rather than a Cloudflare edge address.

Set `BURROWGATE_REPORT_USERNAMES=true` to show who made each request in BurrowGate's traffic log. Passky adds a signed username to the response, which BurrowGate verifies and removes before the response reaches the client. Only usernames that Passky has verified are reported. That means a successful sign-in, a valid token, or a signed-in administrator, who appears as `ADMIN_USERNAME`. Failed sign-in attempts are never reported, so nobody can place arbitrary names in your logs. The setting is off by default because it shares Passky usernames with BurrowGate.

## Administrator interface

The administrator interface is served at `/`. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` to enable it. While `ADMIN_PASSWORD` is empty, the interface stays disabled. Sign-in attempts are limited to five per IP address every fifteen minutes, and a session lasts `ADMIN_SESSION_TTL` seconds after sign-in (one hour by default).

Set `CF_TURNSTILE_SITE_KEY` and `CF_TURNSTILE_SECRET_KEY` to protect the sign-in form with [Cloudflare Turnstile](https://www.cloudflare.com/products/turnstile/). Serve the interface over HTTPS. The session cookie is marked `Secure` when the request or the `X-Forwarded-Proto` header uses HTTPS.

## Password hashing

Passky clients send a hash of the master password, never the password itself. The server hashes it again with Argon2id before storing it. `ARGON2_MEMORY_COST` (KiB) and `ARGON2_TIME_COST` can be raised at any time. The parameters are stored in each hash, and accounts are rehashed with the new values at their next successful sign-in.

Accounts created by Passky 8 have bcrypt hashes. They keep working and are replaced with Argon2id at the account's next successful sign-in.

## Redis

Redis is optional. Without it, sign-in tokens are kept in memory and clients sign in again after a restart. To keep tokens across restarts, set `REDIS_URL` (`redis://` or `rediss://`), or `REDIS_HOST`, `REDIS_PORT`, and `REDIS_PASSWORD`. A `REDIS_HOST` starting with `tls://` connects over TLS.

## Security keys

Passky supports security keys and passkeys (WebAuthn) as a second factor. Set `WEBAUTHN_RP_ID` to the domain of your Passky web client, for example `vault.passky.org`, to enable them. Keys are bound to that domain and its subdomains, so choose it once and keep it. Changing it makes every registered key stop working.

`WEBAUTHN_ORIGINS` lists the origins allowed to use the keys, separated by commas. It defaults to `https://<WEBAUTHN_RP_ID>` and `passky-app://desktop`, the origin the Passky desktop app reports. When you set it yourself, include `passky-app://desktop` to keep security keys working in the desktop app. `WEBAUTHN_RP_NAME` is the name browsers show while a key is registered.

Turning security keys off later does not weaken accounts that use them. Those accounts can still sign in with their backup codes.

## Email

Set `MAIL_ENABLED=true` and the `MAIL_*` variables to let users recover forgotten usernames by email. `MAIL_USE_TLS=true` connects with implicit TLS, usually on port 465.

## Rate limiting

With `LIMITER_ENABLED=true`, each legacy API action can be called once per configured number of seconds from the same IP address. The `LIMITER_*` variables set the window for each action, and `-1` disables the limit for that action.

The same switch turns on the limits of the [REST API](api.md). They are fixed and answer `429` with a `Retry-After` header:

| Requests                                                      | Limit                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------- |
| Sign in                                                       | 10 per minute for each IP address and for each username |
| Create account                                                | 5 per hour for each IP address                          |
| Key derivation parameters                                     | 30 per minute for each IP address                       |
| Username reminder                                             | 3 per hour for each IP address and for each email       |
| Master password confirmations, license and two factor changes | 10 per 10 minutes for each account                      |
| Everything else                                               | 300 per minute for each account                         |

## Maintenance

Maintenance runs inside the server at startup and then daily. It expires premium accounts whose subscription has ended and refreshes the report shown in the administrator interface. No external cron job is needed.

## Reports and statistics

`/?action=getReport` returns daily registration counts and the number of active users. It is disabled by default and returns error `32`. Set `REPORTS_ENABLED=true` to expose it publicly.

`/?action=getStats` returns the server's CPU load, memory usage, and disk usage. It is disabled by default and returns error `33`. Set `STATS_ENABLED=true` to expose it publicly.

Administrators always see both in the administrator interface.

## Observability

Set `METRICS_ENABLED=true` to expose OpenMetrics at `/metrics`, and set `METRICS_TOKEN` to require `Authorization: Bearer <token>`.

HTTP requests are logged without bodies or credentials. `LOG_PRESET` can be `minimal`, `standard`, `detailed`, or `debug`. To send logs to Grafana Loki, set `LOKI_URL`, and `LOKI_USERNAME` and `LOKI_PASSWORD` if your Loki instance requires them.

`/health` returns `{"status":"success"}` and is used by the Docker health check.
