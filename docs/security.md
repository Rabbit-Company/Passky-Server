# Passky Security Whitepaper

How Passky encrypts your vault and shares passwords.

**Applies to Passky Server 10.3 and Passky apps built with PasskyAPI-JS 10.6 or newer.** Last updated December 15, 2026.

## Summary

Passky encrypts every vault item on your device before it is sent anywhere. The server stores only encrypted data and can not read your passwords, even if it is hacked or run by someone you do not trust.

- **End-to-end encryption.** Your master password never leaves your device. Keys are derived with Argon2id and items are encrypted with XChaCha20-Poly1305.
- **Post-quantum sharing.** Shared folders are protected with X-Wing (X25519 + ML-KEM-768), and every signature combines Ed25519 with ML-DSA-87. Breaking one algorithm is not enough.
- **Verified contacts.** You compare a 30 digit code or scan a QR code before you share with someone, so the server can not swap in its own keys.
- **Open and self-hostable.** The client, the server and the cryptography libraries are open source. You can run your own Passky Server and check every claim in this paper against the code.

## Design principles

1. **The server is not trusted with secrets.** It stores encrypted data and checks who may change what. It never receives the master password, the vault key or a folder key.
2. **Standard algorithms only.** Passky uses published standards such as Argon2id (RFC 9106), XChaCha20-Poly1305, Ed25519 (RFC 8032), ML-KEM (FIPS 203) and ML-DSA (FIPS 204). It invents no cryptography of its own.
3. **Hybrid where it matters.** Data that must stay safe for years is protected by a classical algorithm and a post-quantum one together. An attacker has to break both.
4. **Every key has one job.** Keys are separated by purpose with labels, so a key or signature made for one thing can not be reused for another.
5. **Checkable.** The code is open, and the built-in Diagnostics page tests the cryptography on your own device against known answers.

## From master password to keys

Your device turns the master password into two separate keys. One proves who you are to the server. The other encrypts your vault and never leaves the device.

1. **Argon2id.** The master password goes through Argon2id with a random 16 byte salt chosen when the account was created. New accounts use 64 MiB of memory, 3 iterations and 4 lanes. The result is a 32 byte master key.
2. **Splitting the master key.** Keyed BLAKE2b turns the master key into an authentication hash (64 bytes, labelled `authentication`) and a vault key (32 bytes, labelled `encryption`). The master key is then wiped from memory.
3. **What is sent.** Only the authentication hash goes to the server. Knowing it does not reveal the vault key, because both come from the master key through a one-way function.

Argon2id is memory-hard, so each guess of a master password costs an attacker real memory and time. The parameters are stored with the account. Passky accepts only values between 19 MiB and 256 MiB of memory, 2 to 16 iterations and 1 to 16 lanes.

A device remembers the parameters it saw for your account. If a server later offers weaker ones, the client refuses to sign in. This stops a malicious server from making your authentication hash cheaper to attack.

## Signing in

The server never stores the authentication hash as it was sent. It hashes it again with its own Argon2id (64 MiB and 3 iterations by default) and keeps only that result. A stolen database therefore holds neither your master password nor anything that signs you in directly.

- **Second factors.** Accounts can add an authenticator app (TOTP), a YubiKey one-time password, or security keys and passkeys (WebAuthn). The first second factor also creates ten one-time backup codes.
- **Guessing limits.** After 10 wrong second factor codes within an hour, the account refuses further attempts for the rest of that hour. Sign in, account creation and account changes have their own rate limits.
- **No account discovery.** For a username that does not exist, the server answers with stable key derivation parameters that look like a real account's. It does not reveal who has an account.
- **Sessions.** A session token is 32 random bytes. The server keeps only its SHA-256 hash. New REST sessions also store a per-session HMAC-SHA-512 fingerprint of the sign-in IP, without storing the plain IP. Its key is derived from `SERVER_SECRET` with HKDF-SHA-512 and kept outside the session store. A web session ends after 4 hours without requests and after 24 hours at most. A session of the apps and extensions that is bound to its device, as described below, ends after 14 days without requests and after 30 days at most. The apps lock the vault on the device on their own, and unlock it with the master password, a fingerprint or Face ID, so the second factor is asked again only when the session ends. A session reports once what kind of client it is, so a web session can not later claim to be an app to last longer. Every session is bound to the IP it signed in from. A device-bound session of an app or extension can ask at sign in, with every factor, to keep working when the device changes networks. The proof made with the device key then still protects it, and Settings marks such sessions in the list. That choice can be turned back on at any time, which binds the session to its current IP, but it can never be turned off for a running session. A web session and a session without a device key always stay bound to their IP. Each account can have up to 32 active REST and legacy sessions. A new sign-in ends the oldest session when the limit is reached. You can review active REST sessions and revoke one or all sessions from Settings. Sessions of updated clients are also bound to a key agreed at sign in with a hybrid post-quantum key exchange, X448 and ML-KEM-1024 (NIST security level 5), so the key stays secret while either of them holds, also against future quantum computers. The key never crosses the network. Every request carries a one-time HMAC-SHA-512 proof made with it, so a token that leaks without the key, for example from a log, a proxy or a copied request, can not be used or even keep the session alive. The server stores the key only encrypted with XChaCha20-Poly1305, under a separate key derived from `SERVER_SECRET`, so a copy of Redis alone does not reveal it. On the device the key is kept with the session, so it does not protect against malware that copies the whole saved session. A revoked session is remembered until it would have ended, so newer clients ask for the master password and second factor again instead of renewing it with the vault keys they hold. A device that was unlocked when it was lost still holds those keys, so change the master password as well.

## Encrypting the vault

Every field of every item is encrypted on your device with XChaCha20-Poly1305 and the vault key. Each encryption uses a fresh random 24 byte nonce, and a 16 byte tag detects any change.

An item holds a title or website, username, password, notes, folder, favorite flag, two-factor secret, item type and a data field. The data field carries SSH keys, PGP keys, card details and note text. All of these are encrypted, including folder names, the favorite flag and the item type.

- **Fields can not be moved.** Each field is bound to its name and to the encrypted password of its item. A server that swaps fields between items, or puts a username where a password belongs, only causes decryption to fail.
- **Sizes are hidden.** Fields are padded to blocks of 32 characters (256 for notes and data), so the server learns only rough sizes.
- **New master password, new key.** Changing the master password derives a new vault key and encrypts every item again on your device before anything is sent.
- **Nothing can be hidden or rolled back.** Next to the items, the server stores a vault index that only your devices can read: a short hash of every encrypted item with its dates, and a revision number that grows with every change. Each device checks the vault against it and remembers the newest revision it has seen. If a server leaves out an item, brings back an older copy of one, changes one or serves the whole vault as it was weeks ago, your device notices, keeps showing its own copy and asks you what to do.

## The vault at a glance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/security-vault-dark.svg">
  <img src="images/security-vault-light.svg" alt="On your device, the master password goes through Argon2id to a master key, which keyed BLAKE2b splits into an authentication hash and a vault key. The vault key encrypts your items. Only the authentication hash, which the server hashes again for the login check, and the encrypted items reach Passky Server.">
</picture>

The vault key is made on your device from the master password and never leaves it. The server receives only the authentication hash, which it hashes again, and items that are already encrypted.

## Sharing identities

To share, each account creates a sharing identity on its own device. It has two key pairs, both hybrid.

- **Signing key: Ed25519 + ML-DSA-87.** Both algorithms sign the same message, and a signature counts only when both parts verify.
- **Encryption key: X-Wing.** X-Wing combines X25519 with ML-KEM-768, so a secret encrypted to it stays safe unless both are broken.

The public keys are signed with the identity's own signing key and stored on the server, so others can fetch them. The secret keys are encrypted with your vault key before upload, so only you can open them. When you open your identity, the client checks that the secret keys match the public ones the server holds.

Every signature includes a label naming what is signed (an identity, a member list, a folder key, an item). A signature made for one purpose can not be passed off as another.

## Verifying contacts

A server could try to hand you its own keys instead of your colleague's. Passky stops this by having people verify each other once, outside the server, before anything is shared.

- **Contact code.** Each identity has a 30 digit code, shown as six groups of five digits. It comes from a BLAKE2b hash of the username and the signing key, and carries about 100 bits. You compare it in person, on a call or over a channel you trust.
- **QR code.** On a phone you can scan the other person's QR code instead. It carries the full 256 bit fingerprint, so nothing has to be typed.
- **Pinning.** Once verified, the contact's signing key is remembered in your sharing state, which is encrypted with your vault key. Passky refuses to share with a contact you have not verified.
- **Key changes.** If the server later returns a different key for a verified contact, Passky stops and asks you to verify that person again.

## Shared folders

A shared folder has its own random 32 byte folder key. The owner decides who may read and write, signs that decision, and hands the key to each member in a way only that member can open.

1. **Signed member list.** The owner signs a list of members with their verified signing keys and roles: owner, editor or viewer. Each new version carries a revision number and the hash of the previous list, so the versions form a chain.
2. **Folder key for each member.** The owner encrypts the folder key to each member's X-Wing key. The key that wraps it is bound to the folder, the key version, the recipient and the sender. The owner signs every such grant.
3. **Signed items.** Items are encrypted with the folder key in the same way as vault items, and the folder name is encrypted too. The author signs each item together with its folder, key version and revision.
4. **Checks on every read.** A member accepts an item only if its author is an owner or editor in the verified member list and the signature matches the key in that list.

**Removing a member** creates a new folder key. The owner encrypts every item again with it and hands it only to the remaining members, so a removed member can not read anything written afterwards.

**No rollback.** Your device remembers the newest member list and item versions it has seen. If the server sends an older version, or a member list that does not chain to the last one, Passky refuses it. A server can not quietly restore a former member or an old password.

## Sharing at a glance

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/security-sharing-dark.svg">
  <img src="images/security-sharing-light.svg" alt="Owner and member first verify each other's contact code outside the server. The owner signs the member list, encrypts the folder key for each member with X-Wing and writes signed, encrypted items. Passky Server stores the member list, grants and items but can not read them. The member checks that the owner signed the member list, that the grant is for them, that the author may edit the folder and that nothing is older than last seen. Only then is the item opened.">
</picture>

The server stores and passes on signed member lists, folder key grants and items, but can not read or forge them. Each member checks every signature against the contacts they verified before an item is opened.

## Why post-quantum now

Encrypted data copied today can be stored and decrypted later, once an attacker can break the algorithm that protects it. Passwords often stay valid for years, so Passky already uses post-quantum algorithms for sharing, for device unlock on Windows and for new SSH and PGP keys.

Post-quantum algorithms are newer and have had less scrutiny than the classical ones. Passky therefore never uses them alone. Each one is paired with a well studied classical algorithm, and an attacker has to break both.

The vault itself uses symmetric encryption with 256 bit keys. Quantum computers are not expected to make that practical to break, so the vault needs no change.

| Where                   | Classical part | Post-quantum part         |
| ----------------------- | -------------- | ------------------------- |
| Folder keys for members | X25519         | ML-KEM-768 (as X-Wing)    |
| Sharing signatures      | Ed25519        | ML-DSA-87                 |
| Windows Hello unlock    | X25519         | ML-KEM-768 (as X-Wing)    |
| New SSH keys (default)  | Ed25519        | ML-DSA-44                 |
| New PGP keys (default)  | Ed448 and X448 | ML-DSA-87 and ML-KEM-1024 |

## Keys on your devices

**Locking.** Passky locks itself after 5 minutes without use by default, and clears copied passwords from the clipboard after 30 seconds. Both can be changed.

**Fingerprint and face unlock.** You can unlock with biometrics instead of typing the master password. The master password itself is never stored. Passky stores the vault keys under the protection the platform offers, and forgets them after 14 days so the master password is asked for again.

| Platform | How the stored keys are protected                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Windows  | Sealed to a Windows Hello key with X-Wing. Opening them needs Windows Hello.                                                                                                                                                                           |
| macOS    | Sealed to a Secure Enclave key that opens only after a Touch ID match.                                                                                                                                                                                 |
| Android  | Encrypted with an Android Keystore key that needs strong biometrics and is invalidated when new fingerprints are enrolled.                                                                                                                             |
| Linux    | Kept only in the memory of the running app, never on disk or in the keyring, because Linux can not tie a secret to a fingerprint. Passky asks for a fingerprint through fprintd before using them, and for the master password once after every start. |

**SSH agent.** On desktop, Passky can act as an SSH agent for the SSH keys in your vault. Every signature needs your approval, and the prompt names the key and, where possible, the program asking. You can let Passky remember an approval for 10 minutes.

**New SSH and PGP keys.** Passky can create keys for you, listed from the most secure option. Each key is checked before it is saved: it must sign and verify, or agree on a secret, with itself. RSA keys are also checked for correct structure, safe sizes and prime factors.

## What the server can and can not see

Passky assumes the server, or someone who steals its database, may be hostile. This section lists what such an attacker gets and where the protection ends.

**What the server knows**

- Your username, email address and which second factors you use.
- How many items you have, their rough sizes and when each was created and changed.
- For sharing: your public keys, which folders exist, who is a member with which role, and how many items each folder holds.
- Network details such as IP addresses and request times, like any web service.

**What the server can not do**

- Read any item, note, folder name, SSH or PGP key, or two-factor secret in your vault.
- Turn a stolen copy of its database into a way to sign in as you.
- Hide items in your vault, bring back an older copy of an item or roll the whole vault back without your devices noticing.
- Replace a verified contact's keys, forge a member list or a shared item, or roll a shared folder back to an older state without clients noticing.

**Limits**

- **Weak master passwords.** Argon2id makes every guess expensive, but it can not save a password that is easy to guess. Second factors protect signing in, not the encrypted data in a stolen database.
- **Compromised devices.** Malware on a device while Passky is unlocked can read what you can read.
- **Former members.** A member removed from a shared folder keeps whatever they already saw.
- **The web app.** The browser version runs code delivered by the site that serves it. The desktop and mobile apps do not depend on the server for their code.
- **Sign-in factors.** Passkeys, security keys and Touch ID use P-256, which is not post-quantum. They protect signing in and unlocking, not stored data.

## Checking it yourself

You do not have to take this paper on trust. Everything it describes is in public code.

- [Passky Client](https://github.com/Rabbit-Company/Passky-Client) and [Passky Server](https://github.com/Rabbit-Company/Passky-Server), under the EUPL-1.2.
- [PasskyAPI-JS](https://github.com/Rabbit-Company/PasskyAPI-JS), the library that derives keys, encrypts items and runs the sharing protocol, under the MIT license.

Passky and PasskyAPI-JS build on these cryptography libraries, all open source under the MIT license:

| Library                                                          | What it does in Passky                                                          |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [Argon2id-WASM](https://github.com/Rabbit-Company/Argon2id-WASM) | Turns the master password into the master key                                   |
| [Blake2b-JS](https://github.com/Rabbit-Company/Blake2b-JS)       | Splits the master key, hashes vault index entries and makes contact codes       |
| [XChaCha20-JS](https://github.com/Rabbit-Company/XChaCha20-JS)   | Encrypts every item, the vault index and shared items                           |
| [Ed25519-JS](https://github.com/Rabbit-Company/Ed25519-JS)       | Classical half of every sharing signature                                       |
| [ML-DSA-JS](https://github.com/Rabbit-Company/ML-DSA-JS)         | Post-quantum half of every sharing signature, and post-quantum SSH and PGP keys |
| [X-Wing-JS](https://github.com/Rabbit-Company/X-Wing-JS)         | Sends folder keys to members with X25519 and ML-KEM-768                         |
| [ML-KEM-JS](https://github.com/Rabbit-Company/ML-KEM-JS)         | Post-quantum encryption keys in PGP keys                                        |
| [Curve448-JS](https://github.com/Rabbit-Company/Curve448-JS)     | Ed448 and X448 in PGP keys                                                      |

**Self-hosting.** You can run Passky Server yourself with Docker, on SQLite, MySQL, MariaDB or PostgreSQL. Your encrypted data then never leaves infrastructure you control.

**Diagnostics.** The client has a Diagnostics page that runs every algorithm on your own device and compares the results with published test vectors (RFC and NIST) and with answers from OpenSSL. If a device or browser gets any of them wrong, it shows up there.

## Algorithm summary

| Purpose                             | Algorithm                               | Standard                          |
| ----------------------------------- | --------------------------------------- | --------------------------------- |
| Master password to master key       | Argon2id, 64 MiB, 3 iterations, 4 lanes | RFC 9106                          |
| Authentication hash and vault key   | Keyed BLAKE2b                           | RFC 7693                          |
| Item encryption                     | XChaCha20-Poly1305, 256 bit key         | RFC 8439 with the XChaCha20 draft |
| Stored authentication hash (server) | Argon2id, 64 MiB, 3 iterations          | RFC 9106                          |
| Sharing signatures                  | Ed25519 + ML-DSA-87                     | RFC 8032, FIPS 204                |
| Folder keys for members             | X-Wing (X25519 + ML-KEM-768)            | RFC 7748, FIPS 203                |
| Contact codes                       | BLAKE2b-256                             | RFC 7693                          |
| Windows Hello unlock                | X-Wing (X25519 + ML-KEM-768)            | RFC 7748, FIPS 203                |
