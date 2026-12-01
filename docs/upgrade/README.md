# Upgrade

To upgrade your Passky Server, please **select the installation method** that you previously used to set up your server. This will ensure a seamless upgrade process and minimal disruption to your current Passky Server configuration. If you have any issues or concerns during the upgrade process, please do not hesitate to reach out to our support team for assistance.

- [Docker](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/docker.md)
- [Upgrading from Passky Server 8 (PHP)](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/php-to-bun.md)

## Database changes

Passky Server updates the database on startup. It only adds new tables and columns, so existing accounts and passwords keep working and an older Passky Server still runs on the upgraded database. Back up the database before upgrading anyway.

With MySQL, MariaDB or PostgreSQL, the database user needs permission to create and alter tables. Without it, Passky Server still starts, but new features such as signing in with Passky 10 clients, security keys and sharing fail.

## Passky Server 10

Passky Server 10 adds a [REST API](../api.md) at `/api/v1` next to the legacy API, which keeps working unchanged for existing clients. Accounts that use a security key as their only second factor can not sign in with legacy clients, because those clients do not support security keys.
