<h1 align="center">🔒 Passky Server 🔒</h1>

[![GitHub issues](https://img.shields.io/github/issues/Rabbit-Company/Passky-Server?color=blue&style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Server/issues)
[![GitHub stars](https://img.shields.io/github/stars/Rabbit-Company/Passky-Server?style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Server/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/Rabbit-Company/Passky-Server?style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Server/network)
[![GitHub license](https://img.shields.io/github/license/Rabbit-Company/Passky-Server?color=blue&style=for-the-badge)](https://github.com/Rabbit-Company/Passky-Server/blob/main/LICENSE)

### [Download from Official Website](https://passky.org/download)

## Passky Clients

Passky 10 is one app, [Passky Client](https://github.com/Rabbit-Company/Passky-Client), available for:

- Windows, macOS and Linux
- Android and iOS
- Chrome and Firefox, as a browser extension
- Any browser, as the [web vault](https://vault.passky.org)

## What is Passky?

Passky is a simple, modern, lightweight, open source and secure password manager.

[![Passky - Password manager](https://cdn.passky.org/images/youtubeVideo.png)](https://www.youtube.com/watch?v=yrk6cHkgVA8 "Click to watch!")

## Features

- **One vault for everything:** logins, passkeys, SSH keys, PGP keys, secure notes and payment cards, all encrypted on your device.
- **Passkeys:** create and sign in with passkeys in Chrome, Firefox and on Android.
- **Autofill:** fill logins, two factor codes and payment cards with the browser extension, and logins in Android apps and browsers.
- **Built-in authenticator:** keep the two factor codes of your logins next to their passwords.
- **SSH agent:** use your SSH keys from Passky with ssh and Git on Windows, macOS and Linux, and with PuTTY, WinSCP and MobaXterm on Windows, with an approval for every use.
- **Unlock with biometrics:** fingerprint on Android and Linux, Windows Hello on Windows.
- **Strong account protection:** sign in with a second factor from an authenticator app, a YubiKey or a security key, with backup codes for emergencies.
- **IP-bound sessions:** new REST sessions work only from the IP used at sign in. A network change requires signing in again, including a second factor when enabled.
- **Device-bound sessions:** updated apps agree on a session key with post-quantum X448 + ML-KEM-1024 and prove every request with it, so a stolen session token is useless on its own.
- **Vault tamper detection:** your devices notice when a server hides, adds, changes or rolls back items in your vault.
- **Verified sharing:** share folders with people you verified by a contact code or QR code, with post-quantum encryption and roles for who can edit.
- **Password health:** find weak, reused and old passwords.
- **Easy switching:** import from Bitwarden, 1Password, LastPass, Dashlane, NordPass, Keeper, KeePassXC, Chrome and Firefox, and export at any time.
- **Self-hosting:** run your own server with Docker or Umbrel, on SQLite, MySQL, MariaDB or PostgreSQL.

## How Much Does it Cost?

Passky is a **free**, open-source password manager that simplifies your digital life. Both the free and premium plans include advanced security features such as two-factor authentication to ensure the safety and security of your sensitive data.

While the free plan allows you to store up to 100 passwords, the premium plan offers additional benefits such as the ability to store an unlimited number of passwords. [Upgrade to the premium plan](https://passky.org/pricing) to gain access to all of Passky's features and take your password security to the next level.

At Passky, we take your security seriously, and we don't compromise on safety when it comes to password management. [Sign up now](https://vault.passky.org/register) and experience the peace of mind that comes with using Passky.

## How it Works?

Passky is built on **zero-knowledge encryption**. Your master password and your data never leave your device unencrypted, so neither Passky nor anyone with access to the server can read your vault.

1. **Your keys are made on your device.** Your master password goes through **Argon2id**, the winner of the [Password Hashing Competition](https://www.password-hashing.net), designed to make guessing passwords slow and expensive. The result is split with **BLAKE2b** into two independent keys: one to sign in and one to encrypt your vault.
2. **Only the sign-in key reaches the server**, and the server hashes it again with Argon2id before storing it. The encryption key never leaves your device.
3. **Every item is encrypted with XChaCha20-Poly1305**, an authenticated cipher. Any change to stored data is detected, every field is tied to its own item so a server can not move it into another one, and fields are padded so their exact length stays hidden.
4. **Your account stays protected** by an optional second factor and by limits on wrong passwords and wrong codes.
5. **Sharing does not trust the server either.** Every person has their own keys, made on their device. You compare their contact code once, and Passky refuses to share if the server ever hands out a different key. Folder keys are sent with **X25519 and ML-KEM-768** together, so they stay safe even against future quantum computers, and every signature combines **Ed25519 with ML-DSA-87**, including the folder owner's list of who belongs to the folder.
6. **The server can not hide or roll back your data.** Your devices keep an encrypted index of the vault and notice if the server leaves out an item, brings back an older copy of one or serves an older vault.

The [security whitepaper](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/security.md) explains every step in detail, with diagrams, and lists what the server can and can not see.

Accounts created with older versions of Passky keep working and can be upgraded to this design in one step.

## How Does Passky Compare to the Competition?

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/comparison-dark.svg">
  <img src="docs/images/comparison-light.svg" alt="Comparison of Passky with Bitwarden, Proton Pass, NordPass, Dashlane, 1Password and LastPass by price, free plan, open source, self-hosting, Linux app, passkeys, SSO provider reminders, authenticator codes, security keys, IP-bound sessions, device-bound sessions, SSH agent, post-quantum SSH keys, PGP key generation, vault encryption, key derivation, vault tamper detection, password sharing, sharing on the free plan, sharing encryption and contact verification">
</picture>

<details>
<summary>Comparison as a table</summary>

| Feature                |        Passky        |          Bitwarden           | Proton Pass |       NordPass        |   Dashlane   |  1Password  |   LastPass    |
| ---------------------- | :------------------: | :--------------------------: | :---------: | :-------------------: | :----------: | :---------: | :-----------: |
| **Price**              |                      |                              |             |                       |              |             |               |
| Premium price          |       €2.00/mo       |           €1.53/mo           |  €2.99/mo   |       €2.99/mo        |   €3.93/mo   |  €3.65/mo   |   €2.90/mo    |
| Free plan              |    100 passwords     |          Unlimited           |  Unlimited  |    1 active device    |     None     |    None     | 1 device type |
| **Openness**           |                      |                              |             |                       |              |             |               |
| Open source            |         Yes          |             Yes              |     Yes     |          No           |   Partial¹   |     No      |      No       |
| Self-hosting           |         Yes          | Paid features need a license |     No      |          No           |      No      |     No      |      No       |
| **Features**           |                      |                              |             |                       |              |             |               |
| Linux app              |         Yes          |             Yes              |     Yes     |          Yes          |      No      |     Yes     |      No       |
| Passkeys               |         Yes          |             Yes              |     Yes     |          Yes          |     Yes      |     Yes     |      Yes      |
| SSO reminders          |         Yes          |         Requested¹¹          | Unverified  |     Unverified¹³      | Unverified¹⁴ |    Yes¹²    |     No¹⁵      |
| Authenticator codes    |         Yes          |           Premium            |   Premium   |        Premium        |     Yes      |     Yes     |      No²      |
| Security keys for 2FA  |         Yes          |             Yes              |     Yes     |          Yes          |     No³      |     Yes     |    Premium    |
| IP-bound sessions      |        Yes¹⁶         |             No¹⁷             |    No²⁴     |      Unverified       |  Unverified  |    No²⁵     |  Unverified   |
| Device-bound sessions  |        Yes¹⁸         |             No¹⁷             | Unverified  |      Unverified       |  Unverified  | Unverified  |  Unverified   |
| SSH agent              |         Yes          |             Yes              |   Premium   |          No           |      No      |     Yes     |      No       |
| Post-quantum SSH keys  |         Yes⁴         |              No              |     No      |          No           |      No      |     No      |      No       |
| PGP key generation     |         Yes⁵         |              No              |     No      |          No           |      No      |     No      |      No       |
| **Encryption**         |                      |                              |             |                       |              |             |               |
| Vault encryption       |  XChaCha20-Poly1305  |           AES-256⁶           | AES-256-GCM |       XChaCha20       |   AES-256    | AES-256-GCM |    AES-256    |
| Key derivation         |       Argon2id       |      PBKDF2 or Argon2id      |   bcrypt    |       Argon2id        |   Argon2d    |   PBKDF2⁷   |    PBKDF2     |
| Vault tamper detection |        Yes¹⁹         |             No²⁰             | Unverified  |      Unverified       |     No²⁰     | Unverified  |     No²⁰      |
| **Sharing**            |                      |                              |             |                       |              |             |               |
| Password sharing       |         Yes          |             Yes              |     Yes     |          Yes          |     Yes      |     Yes     |      Yes      |
| Sharing on free plan   |         Yes          |           1 person           | 2 people²²  |          No           |      No      |     No      |  One-to-one   |
| Sharing encryption     | X25519 + ML-KEM-768⁸ |           RSA-2048           |   X25519    |        X25519         |   RSA-2048   |  RSA-2048   |   RSA-2048    |
| Contact verification   |      Code or QR      |        Organizations⁹        |    No²³     | Premium, desktop only |     No²¹     | Trust log¹⁰ |     No²¹      |

Personal plans, price per month with yearly billing, without first-year discounts, in EUR as listed for EU visitors. Bitwarden bills only in USD, so its $1.65 is converted at the ECB rate of 4 December 2026. Checked December 2026.

1. Dashlane publishes the source of its mobile apps under a non-commercial licence.
2. LastPass keeps 2FA codes in the vault only on its Teams and Business plans.
3. Dashlane uses security keys only for passwordless sign-in, not as a second factor.
4. ML-DSA-44 + Ed25519. Bitwarden and 1Password create Ed25519 or RSA SSH keys. Proton Pass [creates SSH keys only in its mobile apps](https://proton.me/support/ssh-agent), and its SSH agent needs a paid plan. The others create none.
5. Including post-quantum ML-DSA-87 + Ed448 keys (OpenPGP v6, RFC 9580).
6. Bitwarden accounts created from November 2026 use a newer encryption scheme.
7. 1Password adds a random 128-bit Secret Key to the master password.
8. ML-KEM-768 keeps shared passwords safe against future quantum computers, which could break RSA and X25519.
9. Bitwarden asks to compare fingerprint phrases when people are added to an organization.
10. 1Password checks keys against its Account Trust Log instead of a code people compare.
11. Bitwarden's [social login feature request](https://community.bitwarden.com/t/social-third-party-login/13064?page=3) was still active in November 2026.
12. 1Password [saves which provider you use to sign in to a website](https://support.1password.com/sign-in-with-provider/).
13. A March 2026 [NordPass user report](https://www.reddit.com/r/NordPass/comments/1rig0mk/nord_vs_proton_pass_vs_1password/) says it did not automatically offer to save Google or Apple sign-ins. This does not establish whether a manual reminder exists.
14. An April 2024 [Dashlane feature request](https://www.reddit.com/r/Dashlane/comments/1bswibn/) received a reply saying the feature was on the to-do list. Its current status is unverified.
15. [LastPass Support](https://community.lastpass.com/discussion/1309/so-many-apps-today-use-alternate-methods-for-logging-in-lastpass-needs-to-be-able-to-store-that-info-too) says it does not support storing login details for accounts using providers such as Google, Microsoft, or Apple.
16. New Passky REST tokens require the sign-in IP. Equivalent behavior in the other managers was not verified unless noted.
17. Bitwarden's [vault sync endpoint](https://github.com/bitwarden/server/blob/main/src/Api/Vault/Controllers/SyncController.cs) uses its application authorization policy. Its [bearer-token validation](https://github.com/bitwarden/server/blob/main/src/SharedWeb/Utilities/ServiceCollectionExtensions.cs) does not compare the request IP with the sign-in IP, and accepts the token without a proof from a device key. Self-hosted Bitwarden servers run this code.
18. Updated Passky apps agree on a session key with a hybrid post-quantum key exchange (X448 + ML-KEM-1024, NIST level 5) and prove every request with HMAC-SHA-512, so a copied token is refused, also from the same IP. The key never crosses the network. It is stored with the session on the device, so malware that copies the whole saved session is not stopped.
19. Passky keeps an encrypted index of every item on the server, and each device remembers the newest revision it saw, so a server that hides, adds, changes or rolls back items is noticed.
20. The ETH Zurich and USI study [Zero Knowledge (About) Encryption](https://eprint.iacr.org/2026/058) (USENIX Security 2026) showed that a malicious server could change or swap vault items without the client noticing, in Bitwarden (BW04, BW05), LastPass (LP05, LP06) and Dashlane (DL01). Dashlane [accepts this trade-off](https://www.dashlane.com/blog/zero-knowledge-malicious-server). Bitwarden and [LastPass](https://blog.lastpass.com/posts/details-on-hardening-in-response-to-eth-zurich-reported-security-issues) plan changes, which were not verified to have shipped.
21. In the same study, a malicious server could replace the key a shared item is encrypted for (LP07, DL02). Dashlane plans no fix and is evaluating key transparency. LastPass plans to stop recipient keys from being substituted.
22. [Proton Pass Free](https://proton.me/pass/pricing) shares whole vaults with up to 2 people. Sharing single items needs a paid plan.
23. Proton's [Key Transparency](https://proton.me/support/key-transparency) checks keys only in Proton Mail, as a beta.
24. A Proton Pass user reported that the app keeps them signed in when they turn on a VPN, and that they can still save new passwords, so the server accepts the session from a different IP.
25. A 1Password user reported that it never asks them to sign in again when they connect to or disconnect from their VPN, so the session keeps working from a different IP.

Unverified means public evidence did not establish current support or absence. Browser autofill is available in all seven managers, so it is not shown as a difference.

The table is generated together with the images by `bun scripts/comparison.ts`.

</details>

## Installation

Passky Server runs on [Bun](https://bun.com/) and stores data in SQLite, MySQL, MariaDB, or PostgreSQL. It can be installed in multiple ways.

- [Docker](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/installation/docker.md) (Recommended)
- [Umbrel](https://apps.umbrel.com/app/passky-server) (One-click Install)

All settings are described in the [configuration reference](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/configuration.md).

Clients talk to the server through the [REST API](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/api.md). How clients encrypt and share data is described in the [security whitepaper](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/security.md).

New REST sessions are tied to the IP used at sign in through an HMAC-SHA-512 fingerprint. The server stores no plain IP in the session record. The fingerprint key, and the key that encrypts device-bound session keys, are derived from `SERVER_SECRET` with HKDF-SHA-512. If `SERVER_SECRET` is empty, the server generates a random secret at startup, including when Redis is enabled. These sessions end after a restart. To preserve sessions across restarts or share them across instances, set the same random `SERVER_SECRET` on every instance. The client README includes the session flow diagram.

Each account can have up to 32 active sessions across the REST and legacy APIs. A successful sign-in beyond that limit ends the oldest session and removes its token. Sessions issued before this limit was introduced remain valid until they expire and do not count toward the limit.

## Upgrade

To upgrade your Passky Server, please **select the installation method** that you previously used to set up your server. This will ensure a seamless upgrade process and minimal disruption to your current Passky Server configuration. If you have any issues or concerns during the upgrade process, please do not hesitate to reach out to our support team for assistance.

- [Docker](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/docker.md)
- [Upgrading from Passky Server 8 (PHP)](https://github.com/Rabbit-Company/Passky-Server/blob/main/docs/upgrade/php-to-bun.md)

## Development

```sh
bun install
bun run test
bun run typecheck
bun run format
bun run dev
```

`bun run format` formats the code with `bun fmt`, and `bun run format:check` only reports files that need it. `bun run dev` starts the server with file watching. Settings are read from `.env`. The tests never load it and always run against an in-memory SQLite database.

Pull requests to `main` run the type check and test suite. Pushes to `main` publish `rabbitcompany/passky-server:latest`, and GitHub releases publish the versioned image tags.

## License

Passky Server is licensed under the [European Union Public Licence v. 1.2](https://github.com/Rabbit-Company/Passky-Server/blob/main/LICENSE) (EUPL-1.2). Releases up to and including 8.1.8 were published under the GNU General Public License v3.0 and remain available under those terms.
