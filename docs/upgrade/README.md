# Upgrade

To upgrade your Passky Server, please **select the installation method** that you previously used to set up your server. This will ensure a seamless upgrade process and minimal disruption to your current Passky Server configuration. If you have any issues or concerns during the upgrade process, please do not hesitate to reach out to our support team for assistance.

- [Docker](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/docker.md)
- [Upgrading from Passky Server 8 (PHP)](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/php-to-bun.md)

## Database changes

Passky Server updates the database on startup. It adds new tables and columns and widens columns that became too small, so existing accounts and passwords keep working and an older Passky Server still runs on the upgraded database. Back up the database before upgrading anyway.

With MySQL, MariaDB or PostgreSQL, the database user needs permission to create and alter tables. Without it, Passky Server still starts, but new features such as signing in with Passky 10 clients, security keys and sharing fail.

## Passky Server 10

Passky Server 10 adds a [REST API](../api.md) at `/api/v1` next to the legacy API, which keeps working unchanged for existing clients. Accounts that use a security key as their only second factor can not sign in with legacy clients, because those clients do not support security keys.

## Passky Server 10.1

Sharing moves to post-quantum signatures (sharing version 2): every signature combines Ed25519 with ML-DSA-87. Sharing version 1 signed with Ed25519 alone, which recent attacks on 256-bit elliptic curves no longer make safe to trust.

On the first start, Passky Server 10.1 deletes all version 1 sharing data: sharing identities, the shared folders their owners created, the items in those folders and folder memberships. Accounts and their own passwords are not touched. Everyone who used sharing sets it up again with an updated Passky client (one built with PasskyAPI-JS 10.2 or newer), verifies their contacts again and creates their shared folders again. Older clients can no longer set up sharing.

Items can now hold up to 140,000 encrypted characters of `data` (before: 70,000), so post-quantum PGP keys fit: an ML-DSA-87 + Ed448 key pair is about 52,000 characters before encryption. The column is already large enough in every supported database (`MEDIUMTEXT` in MySQL and MariaDB, `TEXT` in PostgreSQL and SQLite), so no migration is needed. The legacy `?action=` API keeps its old limit.

Each account also gets a vault index: two new columns in the `users` table, `vault_index` and `vault_index_revision`, added on the first start. Updated Passky clients create the index the first time they open a vault and use it to notice when a server leaves out items, brings back older copies or changes them. Once an account has an index, every change to its vault must update the index too. Older clients can still sign in and read the vault, but saving changes asks them to update Passky (error `409 CLIENT_UPDATE_REQUIRED`, or error `37` on the legacy API).

After restoring a database backup, each updated device notices that the vault is older than the one it saw last and asks its owner once whether to keep the restored vault or to restore the missing items from the copy on that device. This is expected after a restore.

## Passky Server 10.2

REST sessions are now bound to the IP address used at sign in. The server keeps a keyed fingerprint of the address, not the address itself. Set `SERVER_SECRET` to a stable random value (`openssl rand -hex 32`) and use the same value on every instance. The server derives a separate key from it for each use. The installers generate one. Without it, the server makes a new secret at each start and REST sessions end after a restart. Sessions created by earlier versions keep working until they expire.

Each account can have 32 active sessions, REST and legacy together. A new sign in beyond that ends the oldest one. Updated Passky clients list active sessions with their client type, version and activity, can revoke one or all of them, and check every 30 to 60 seconds whether the vault changed instead of loading it again.

Clients built with PasskyAPI-JS 10.4 or newer bind their sessions to a key agreed with X448 and ML-KEM-1024 at sign in. Every request then carries a one-time HMAC-SHA-512 proof, so a stolen token is useless without that key. The server keeps these keys encrypted under a key derived from `SERVER_SECRET`, which is one more reason to set it. Older clients keep plain bearer sessions. If your reverse proxy filters request headers, let `Passky-Proof` through. A revoked session now answers `401 UNAUTHORIZED` with `details.reason` set to `REVOKED` until it would have ended anyway. Clients built with PasskyAPI-JS 10.3 or newer then ask for the master password instead of renewing the session with the vault keys they hold. Older clients only read the error code and renew as before. When Redis can not be reached, the REST API now answers `503 STORE_UNAVAILABLE` with `Retry-After` instead of `500 INTERNAL_ERROR`.

The new `REVERSE_PROXY` setting says which header holds the client IP. See [Configuration](../configuration.md). Left unset, Passky reads `X-Forwarded-For`, or `X-Real-IP` without it, from proxies on loopback and private networks as before, so Docker, Umbrel and nginx on the same machine or network need no change. The setup that needs a change is Cloudflare in front of your own proxy: `CF-Connecting-IP` is no longer trusted from private networks, because any device there could set it. Set `REVERSE_PROXY=x-forwarded-for` and list your proxy and [Cloudflare's ranges](https://www.cloudflare.com/ips/) in `TRUSTED_PROXIES`, or use `REVERSE_PROXY=cloudflare` when Cloudflare connects to Passky directly. With BurrowGate nothing changes: setting `BURROWGATE_ORIGIN_SECRET` still selects it, and `REVERSE_PROXY=burrowgate` now says so explicitly.

## Passky Server 10.3

Sessions last longer, so people sign in less often. A web session now ends after 4 hours without requests and after 24 hours at most (before: 30 minutes and 12 hours). A device-bound session of an app or extension ends after 14 days without requests and after 30 days at most. Sessions created before IP binding keep the old limits until they expire. Redis keeps these sessions and the list of each account's sessions longer, which takes a little more memory but needs no change.

A session reports its client type only once, so a web session can not later claim to be an app to last longer. The new client types `ios` and `safari-extension` are recognized.

Clients built with PasskyAPI-JS 10.6 or newer can ask at sign in for a device-bound session that keeps working when the device changes networks. Only apps and extensions get it. A web session and a session without a device key stay bound to their IP. The choice can be undone at any time, which binds the session to the current IP, but it can never be turned off for a running session. Older clients and older servers ignore it. Updated clients also check every 15 to 30 seconds whether the vault changed, which stays well within the default rate limits.
