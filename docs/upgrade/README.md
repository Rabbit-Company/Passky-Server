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
