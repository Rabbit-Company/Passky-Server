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
  <img src="docs/images/comparison-light.svg" alt="Comparison of Passky with Bitwarden, Proton Pass, NordPass, Dashlane, 1Password and LastPass by price, free plan, open source, self-hosting, Linux app, passkeys, SSO provider reminders, authenticator codes, password health, custom fields, security keys, IP-bound sessions, device-bound sessions, SSH agent, post-quantum SSH keys, PGP key generation, vault encryption, key derivation, vault tamper detection, password sharing, sharing on the free plan, sharing encryption and contact verification">
</picture>

<details>
<summary>Comparison as a table</summary>

<!-- comparison -->

| Feature                |        Passky         |           Bitwarden            | Proton Pass  |     NordPass     |    Dashlane     |  1Password   |     LastPass     |
| ---------------------- | :-------------------: | :----------------------------: | :----------: | :--------------: | :-------------: | :----------: | :--------------: |
| **Price**              |                       |                                |              |                  |                 |              |                  |
| Premium price          |       €2.00/mo        |            €1.53/mo            |   €2.99/mo   |     €2.99/mo     |    €3.93/mo     |   €3.65/mo   |     €2.90/mo     |
| Free plan              |     100 passwords     |           Unlimited            |  Unlimited   |       Yes¹       |       No²       |     No³      |  1 device type⁴  |
| **Location**           |                       |                                |              |                  |                 |              |                  |
| Company based in       |     Slovenia (EU)     |              USA⁵              | Switzerland⁶ | Lithuania (EU)⁷  | USA and France⁸ |   Canada⁹    |      USA¹⁰       |
| Data stored in Europe  |         Yes¹¹         |             Yes¹²              |    Yes¹³     | Business plans¹⁴ |      Yes¹⁵      |    Yes¹⁶     | Business plans¹⁷ |
| **Openness**           |                       |                                |              |                  |                 |              |                  |
| Open source            |          Yes          |              Yes               |     Yes      |    Not found     |    Partial¹⁸    |  Not found   |    Not found     |
| Self-hosting           |          Yes          | Paid features need a license¹⁹ |  Not found   |    Not found     |    Not found    |  Not found   |    Not found     |
| **Features**           |                       |                                |              |                  |                 |              |                  |
| Linux app              |          Yes          |              Yes               |     Yes      |       Yes        |    Not found    |     Yes      |    Not found     |
| Passkeys               |          Yes          |              Yes               |     Yes      |       Yes        |       Yes       |     Yes      |       Yes        |
| SSO reminders          |          Yes          |          Requested²⁰           |  Unverified  |    Unverified    |   Unverified    |    Yes²¹     |       No²²       |
| Authenticator codes    |          Yes          |            Premium             |   Premium    |     Premium      |       Yes       |     Yes      | Business plans²³ |
| Password health        |          Yes          |           Premium²⁴            |     Yes      |    Premium²⁵     |       Yes       |     Yes      |    Premium²⁶     |
| Custom fields          |          Yes          |              Yes               |  Premium²⁷   |       Yes        |   Unverified    |     Yes      |       Yes        |
| Security keys for 2FA  |          Yes          |              Yes               |     Yes      |       Yes        |   See note²⁸    |     Yes      |     Premium      |
| IP-bound sessions      |         Yes²⁹         |              No³⁰              |  Unverified  |    Unverified    |   Unverified    |  Unverified  |    Unverified    |
| Device-bound sessions  |         Yes³¹         |              No³⁰              |  Unverified  |    Unverified    |   Unverified    |  Unverified  |    Unverified    |
| SSH agent              |          Yes          |              Yes               |  Premium³²   |    Not found     |    Not found    |     Yes      |       No³³       |
| Post-quantum SSH keys  |         Yes³⁴         |              No³⁵              |  Not found   |    Not found     |    Not found    |     No³⁶     |    Not found     |
| PGP key generation     |         Yes³⁷         |           Not found            |  Not found   |    Not found     |    Not found    |  Not found   |    Not found     |
| **Encryption**         |                       |                                |              |                  |                 |              |                  |
| Vault encryption       | XChaCha20-Poly1305³⁸  |           AES-256³⁹            | AES-256-GCM  |    XChaCha20     |     AES-256     | AES-256-GCM  |     AES-256      |
| Key derivation         |      Argon2id⁴⁰       |       PBKDF2 or Argon2id       |    bcrypt    |     Argon2id     |     Argon2d     |   PBKDF2⁴¹   |      PBKDF2      |
| Vault tamper detection |         Yes⁴²         |           See note⁴³           |  Unverified  |    Unverified    |   See note⁴³    |  Unverified  |    See note⁴³    |
| **Sharing**            |                       |                                |              |                  |                 |              |                  |
| Password sharing       |          Yes          |              Yes               |     Yes      |       Yes        |       Yes       |     Yes      |       Yes        |
| Sharing on free plan   |          Yes          |           1 person⁴⁴           |  2 people⁴⁵  |       No⁴⁶       |  No free plan   | No free plan |    One-to-one    |
| Sharing encryption     | X25519 + ML-KEM-768⁴⁷ |            RSA-2048            |  Curve25519  |      X25519      |    RSA-2048     |   RSA-2048   |     RSA-2048     |
| Contact verification   |      Code or QR       |        Organizations⁴⁸         | Unverified⁴⁹ |    Unverified    |   See note⁴³    |  Unverified  |    See note⁴³    |

Personal plans, price per month with yearly billing, without first-year discounts, in EUR as listed for EU visitors. Bitwarden bills only in USD, so its $1.65 is converted at the ECB rate of 4 December 2026.

Made by Passky from public information of each company, checked in December 2026. Products and prices change, so please check the website of the company before you decide.

Not found means that we found no mention of the feature in the public documentation of the company. Unverified means that we could not confirm whether the feature exists.

Other product names are trademarks of their owners, who are not affiliated with Passky and did not take part in this comparison.

1. NordPass's [support page](https://support.nordpass.com/hc/en-us/articles/360006700458-Premium-vs-Free-version-of-NordPass) describes one active session at a time on the free plan, while its [pricing page](https://nordpass.com/plans/) lists access on multiple devices.
2. Dashlane [ended its free plan](https://www.dashlane.com/blog/dashlane-free-ending) on 16 September 2025.
3. 1Password offers [a free trial](https://1password.com/pricing/personal) instead of a free plan.
4. LastPass Free works on [one device type](https://www.lastpass.com/pricing/lastpass-premium-vs-free), computers or mobile devices.
5. Bitwarden Inc. is [incorporated in Delaware](https://bitwarden.com/terms/), USA.
6. Proton AG is [a Swiss company](https://proton.me/legal/terms) in Geneva.
7. NordPass is made by Nord Security, whose [global headquarters are in Lithuania](https://investlithuania.com/success-stories/nord-security/). Its [business terms](https://business.nordsec.com/legal/terms-of-service/nordpass) name Nord Security Inc. in the USA.
8. Dashlane provides its service through [Dashlane USA, Inc. in New York and Dashlane SAS, a French company](https://www.dashlane.com/terms).
9. 1Password is [a Canadian company](https://1password.com/legal/privacy) with headquarters in Toronto.
10. LastPass is operated by [LastPass US LP](https://www.lastpass.com/legal-center/terms-of-service/personal).
11. You choose the server in the European Union or in the United States when you create your account, or run your own.
12. Bitwarden offers [storage in the European Union or the United States](https://bitwarden.com/help/server-geographies/).
13. Proton Pass stores data on servers [only in Switzerland, Germany or Norway](https://proton.me/pass/privacy-policy).
14. NordPass lets [business customers choose a data center](https://support.nordpass.com/hc/en-us/articles/18335505191441-Multiple-data-centers-for-NordPass-business-FAQs) in the EU or the USA. We found no such choice for personal plans.
15. Dashlane stores encrypted data [in its EU region by default](https://support.dashlane.com/hc/en-us/articles/360012686840-Security-at-Dashlane).
16. Accounts on 1Password.eu are [stored in the European Union](https://support.1password.com/regions/).
17. LastPass says that [personal accounts are stored in the United States](https://support.lastpass.com/help/if-i-have-linked-my-personal-account-where-is-my-data-stored), while business customers can ask for storage in Europe.
18. Dashlane publishes the source of its [mobile apps](https://github.com/Dashlane) under a non-commercial licence.
19. Some features of a self-hosted Bitwarden server need [a license file](https://bitwarden.com/help/licensing-on-premise/) from a paid plan.
20. Bitwarden's [social login feature request](https://community.bitwarden.com/t/social-third-party-login/13064?page=3) was still active in November 2026.
21. 1Password [saves which provider you use to sign in to a website](https://support.1password.com/sign-in-with-provider/).
22. [LastPass Support](https://community.lastpass.com/discussion/1309/so-many-apps-today-use-alternate-methods-for-logging-in-lastpass-needs-to-be-able-to-store-that-info-too) says it does not store login details for accounts that use providers such as Google, Microsoft or Apple.
23. LastPass offers codes for saved logins [on its Teams and Business plans](https://support.lastpass.com/s/document-item?language=en_US&bundleId=lastpass&topicId=LastPass/about_totps_for_your_password_items.html).
24. Bitwarden's [vault health reports](https://bitwarden.com/help/reports/) need Premium. On the free plan, the browser extension [shows how many passwords are weak or reused](https://bitwarden.com/help/browser-extension-vault-health-reports/).
25. NordPass Premium has [Password Health](https://support.nordpass.com/hc/en-us/articles/360012506958-Password-Health). We could not confirm whether the free plan includes it.
26. LastPass [offers its Security Dashboard](https://support.lastpass.com/s/document-item?language=en_US&bundleId=lastpass&topicId=LastPass%2Fsecurity-bulletin-recommended-actions-free-premium-families.html&_LANG=enus) to Premium and Families subscribers.
27. Proton Pass includes custom fields for logins [in its paid plans](https://proton.me/support/pass-custom-field).
28. Dashlane supports security keys for [passwordless login](https://support.dashlane.com/hc/en-us/articles/26705672883602-Passwordless-login-with-a-security-key). We found no statement about using them as a second factor.
29. New Passky sessions work only from the IP address that was used to sign in.
30. Bitwarden's public [token validation code](https://github.com/bitwarden/server/blob/main/src/SharedWeb/Utilities/ServiceCollectionExtensions.cs) contains no check of the sign-in IP address or of a device key.
31. Passky apps agree on a session key with X448 + ML-KEM-1024 and prove every request with HMAC-SHA-512, so a copied token is refused. Malware that copies the whole saved session from a device is not stopped.
32. Proton Pass includes [its SSH agent](https://proton.me/support/ssh-agent) in the paid plans.
33. LastPass [describes storing SSH keys in Secure Notes](https://blog.lastpass.com/posts/supply-chain-attacks), while an [independent comparison lists no SSH agent](https://passwordmanagermanager.com/password-managers/lastpass). Storing a key in a note does not make it available to SSH clients.
34. ML-DSA-44 + Ed25519.
35. Bitwarden supports [Ed25519 and RSA keys](https://bitwarden.com/help/about-ssh/).
36. 1Password supports [Ed25519 and RSA keys](https://www.1password.dev/ssh/manage-keys).
37. Including post-quantum ML-DSA-87 + Ed448 keys (OpenPGP v6, RFC 9580).
38. XChaCha20-Poly1305 can encrypt a practically unlimited number of messages with random nonces and needs no special hardware to resist timing attacks, according to the [libsodium documentation](https://doc.libsodium.org/secret-key_cryptography/aead). AES-256 is a secure standard too, and yellow only means that it does not have both of these properties.
39. Bitwarden accounts created from November 2026 use a newer encryption scheme.
40. Green marks Argon2, a [memory-hard function](https://www.rfc-editor.org/rfc/rfc9106.html) that makes guessing passwords on special hardware more expensive. [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) recommends Argon2id first, and accepts bcrypt and PBKDF2 with strong settings.
41. 1Password adds a random 128-bit [Secret Key](https://agilebits.github.io/security-design/deepKeys.html) to the master password.
42. Passky keeps an encrypted index of every item on the server, and each device remembers the newest revision it saw, so a server that hides, adds, changes or rolls back items is noticed.
43. A [2026 study by ETH Zurich and USI](https://eprint.iacr.org/2026/058) examined how Bitwarden, Dashlane and LastPass behave with a malicious server. The companies have responded, and Bitwarden says it addressed all reported issues, so please read the current statements of [Bitwarden](https://bitwarden.com/blog/security-through-transparency-eth-zurich-audits-bitwarden-cryptography/), [Dashlane](https://www.dashlane.com/blog/zero-knowledge-malicious-server) and [LastPass](https://blog.lastpass.com/posts/details-on-hardening-in-response-to-eth-zurich-reported-security-issues).
44. Bitwarden's [free organization](https://bitwarden.com/help/about-organizations/) has two members, you and one other person.
45. [Proton Pass Free](https://proton.me/pass/pricing) shares vaults with up to 2 people.
46. NordPass offers [sharing of items](https://support.nordpass.com/hc/en-us/articles/40567221760529-How-to-share-NordPass-items-on-desktop-devices) to Premium and Business users.
47. Green marks protection against future quantum computers, which [ML-KEM](https://csrc.nist.gov/pubs/fips/203/final) is made for. RSA-2048 and X25519 are secure against the computers of today.
48. Bitwarden shows [fingerprint phrases](https://bitwarden.com/help/fingerprint-phrase/) that can be compared when people are added to an organization.
49. Proton describes automatic key checks in its [Key Transparency paper](https://proton.me/files/proton_keytransparency_whitepaper.pdf). We could not confirm how Proton Pass uses them today.

<!-- /comparison -->

Browser autofill is available in all seven managers, so it is not shown as a difference. Is something wrong or out of date? [Open an issue](https://github.com/Rabbit-Company/Passky-Server/issues) and we will correct it.

The table and the images are generated by `bun scripts/comparison.ts`.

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
