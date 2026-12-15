# REST API

Passky Server 10 serves a JSON API at `/api/v1`. The full description of every endpoint is available as OpenAPI at `/api/v1/openapi.json`. The legacy `?action=` API keeps working for older clients.

Every value stored in the vault is encrypted on the device. The server only ever sees ciphertext, the Argon2id parameters and a hash derived from the master password.

## Conventions

- Request and response bodies are JSON. Requests with a body must send `Content-Type: application/json`.
- Signed in requests send `Authorization: Bearer <token>`.
- Successful requests answer `200`, `201`, `202` or `204`. Failed requests answer with a matching status and this body:

```json
{
	"error": {
		"code": "VALIDATION_FAILED",
		"message": "email must be a valid email address.",
		"details": { "field": "email" }
	}
}
```

The `code` never changes, so clients can react to it. The `message` is written for people.

| Code                                 | Status   | Meaning                                                                                |
| ------------------------------------ | -------- | -------------------------------------------------------------------------------------- |
| `VALIDATION_FAILED`                  | 422      | `details.field` names the invalid field, for example `passwords[3].website`            |
| `INVALID_JSON`                       | 400      | The body is not a JSON object                                                          |
| `UNSUPPORTED_MEDIA_TYPE`             | 415      | The body is not sent as JSON                                                           |
| `UNAUTHORIZED`                       | 401      | The session is missing or has ended. `details.reason` is `REVOKED` when it was revoked |
| `INVALID_CREDENTIALS`                | 401      | The username or password is wrong                                                      |
| `SECOND_FACTOR_REQUIRED`             | 401      | Repeat the sign in with a second factor                                                |
| `INVALID_SECOND_FACTOR`              | 401, 422 | The code or security key was not accepted                                              |
| `INVALID_PASSWORD`                   | 403      | The master password confirmation is wrong                                              |
| `PASSWORD_LIMIT_REACHED`             | 403      | The account can not store more passwords                                               |
| `SERVER_FULL`                        | 403      | The server does not accept new accounts                                                |
| `NOT_FOUND`                          | 404      | The endpoint or resource does not exist                                                |
| `USERNAME_TAKEN`                     | 409      | Choose another username                                                                |
| `VAULT_CHANGED`                      | 409      | Another device changed the vault. Load it again and retry                              |
| `VAULT_INDEX_CHANGED`                | 409      | The vault index moved on. Load the vault again and retry                               |
| `CLIENT_UPDATE_REQUIRED`             | 409      | The vault has an index, so changes must send one. Update the client                    |
| `RATE_LIMITED`                       | 429      | Wait for the seconds in `Retry-After`                                                  |
| `MAIL_DISABLED`, `WEBAUTHN_DISABLED` | 503      | The feature is turned off on this server                                               |
| `STORE_UNAVAILABLE`                  | 503      | The server can not reach Redis. Retry after the seconds in `Retry-After`               |

## Signing in

1. `GET /accounts/{username}/kdf` returns the Argon2id parameters, or `null` for accounts that still use the original key derivation. Unknown usernames get stable parameters that look like those of a new account, so the answer does not show which accounts exist.
2. Derive the keys on the device and send the authentication hash to `POST /sessions` with `username` and `password`.
3. Accounts with two factor authentication answer `401 SECOND_FACTOR_REQUIRED`. `details.methods` lists what the account can use: `totp`, `yubikey`, `security-key` and `backup-code`. With a security key, `details.securityKey` holds the WebAuthn request options.
4. Send the same request again with `otp`, `backupCode` or `securityKey`. The answer contains the `token`, when it expires and the account.

Every authenticator code and backup code works once, even when two requests arrive together. After 10 wrong second factors in an hour, the account answers `429 RATE_LIMITED` for the rest of that hour, on this API and on the legacy API alike. The password step is not affected.

Sessions end after 4 hours without requests and after 24 hours at most. A device-bound session whose client type is an app or extension (`android`, `ios`, `windows`, `linux`, `macos`, `chromium-extension`, `firefox-extension` or `safari-extension`) ends after 14 days without requests and after 30 days at most. The client type can be set once, later calls only change the version. New REST sessions are bound to the IP used at sign in through an HMAC fingerprint. Requests from another IP receive `401 UNAUTHORIZED`. A client that signs in with `deviceKey` can send `ipBound: false` to keep the session working on other networks. The response then contains `ipBound: false`. The session follows the device only once its client type is an app or extension, and a web session stays bound. `PATCH /sessions/current` with `ipBound: true` binds the session to the IP of that request. `ipBound: false` there answers `422`, because the binding can be loosened only at sign in. A master password change returns a session bound to the current IP. `GET /sessions` lists active REST sessions with their client type, version, activity times and `ipBound`. `PATCH /sessions/current` sets the client type and version, or with `ipBound: true` binds the session to the current IP. `DELETE /sessions/{id}` revokes one session. Until a revoked session would have ended on its own, its token answers `401 UNAUTHORIZED` with `details.reason` set to `REVOKED`. Clients should then ask for a full sign in instead of renewing the session with keys they hold. Expired sessions, sessions used from another IP and sessions that signed out have no reason. `DELETE /sessions/current` signs out this session. `DELETE /sessions` signs out every REST session and legacy token. Older REST sessions created before IP binding remain valid until they expire and may not appear in the list.

### Device-bound sessions

A client can bind its session to a key that never crosses the network. The key exchange is hybrid post-quantum: X448 and ML-KEM-1024 (FIPS 203, NIST security level 5), so the key stays secret while either of them holds.

1. The client creates an X448 key pair and an ML-KEM-1024 key pair and sends `deviceKey` when it signs in: the X448 public key (56 bytes) followed by the ML-KEM-1024 encapsulation key (1,568 bytes), base64url, 2,166 characters.
2. After the password and second factor are accepted, the server creates its own X448 key pair, computes the X448 shared secret and encapsulates to the ML-KEM-1024 key. The answer has `deviceBound: true`, `serverTime` (the server's clock in milliseconds) and `deviceCiphertext`: the server's X448 public key (56 bytes) followed by the ML-KEM-1024 ciphertext (1,568 bytes), base64url.
3. Both sides derive a 64 byte MAC key with HKDF-SHA-512. The input key material is the ML-KEM-1024 shared secret followed by the X448 shared secret, the salt is `passky-device-binding-v1`, and the info is the device's X448 public key, the server's X448 public key, the SHA-512 of the encapsulation key and the SHA-512 of the ciphertext. An all-zero X448 shared secret is refused.

Servers without this feature leave `deviceBound` out, and the client must then send no proofs. The server keeps the MAC key only encrypted with XChaCha20-Poly1305, under a key derived from `SERVER_SECRET` with HKDF-SHA-512 and bound to the session. From then on every request of the session needs a `Passky-Proof` header next to the bearer token:

```
Passky-Proof: v1.<unix seconds>.<nonce>.<mac>
```

The nonce is 16 random bytes and the MAC is HMAC-SHA-512, both base64url. The MAC covers these lines, joined with `\n`:

```
passky-proof-v1
<method, such as GET>
<path after /api/v1/ with the query, such as passwords?since=4&check=1>
<unix seconds>
<nonce>
<SHA-512 of the token, lowercase hex>
<SHA-512 of the request body as sent, lowercase hex, of nothing when there is none>
```

Each proof works once, and its time may differ from the server's by 5 minutes at most. Without a valid proof the server answers `401 UNAUTHORIZED` with `details.reason` set to `PROOF_REQUIRED`, `PROOF_INVALID` or `PROOF_EXPIRED` and `details.serverTime`. A client whose clock is wrong corrects it with that time and tries once more. A request without a valid proof does not keep the session alive. A master password change keeps the new session bound to the same MAC key. `GET /sessions` shows `deviceBound` for every session. Changing `SERVER_SECRET` ends device-bound sessions, like it ends the IP binding.

An account can have 32 active sessions in total across the REST and legacy APIs. A successful sign-in over the limit revokes the oldest indexed session. Sessions issued before this limit was introduced remain valid until they expire and are not included in the count.

For an indexed vault, `GET /passwords?since={revision}&check=1` returns `{ "unchanged": true, "revision": 4 }` when revision 4 is still current, or `{ "unchanged": false, "revision": 5 }` when it changed. This check reads only `users.vault_index_revision`. The client then loads `GET /passwords` to download and verify the encrypted vault. `GET /passwords?since={revision}` without `check=1` returns the full vault when its revision changed. Accounts without a vault index always return the full vault unless `check=1` is used.

## Passwords

| Request                                | Purpose                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /passwords`                       | Every password of the account                                                |
| `POST /passwords`                      | Store a password and answer with its `id`                                    |
| `GET`, `PUT`, `DELETE /passwords/{id}` | Read, replace or delete one password                                         |
| `PATCH /passwords`                     | Change fields of many passwords at once, for example moving them to a folder |
| `POST /passwords/import`               | Store many passwords at once                                                 |
| `DELETE /passwords`                    | Delete every password                                                        |
| `PUT /passwords/index`                 | Save the vault index without changing any password                           |

`website`, `username`, `password` and `message` are required. `folder`, `favorite`, `otp`, `kind` and `data` are optional and default to an empty string. Batch changes and imports are applied completely or not at all. The legacy `?action=` API accepts the same optional fields on `savePassword`, `editPassword`, `importPasswords` and `changeMasterPassword`, and answers `307` or `308` when `kind` or `data` is invalid.

Every stored password also carries `createdAt`, `updatedAt` and `passwordChangedAt` (ISO 8601). Clients that keep a vault index send all three with every change and the server stores them as sent, to the millisecond, as long as each is between the year 2000 and one day from now. When a client sends none, the server sets them:

- `updatedAt` moves on every change.
- `passwordChangedAt` moves only when `password` or `data` changes, so moving an item to a folder does not count. Replacing a password with `PUT` always counts as a change.
- Changing the master password re-encrypts items without touching any of the three.
- Imports may send the original `createdAt`, `updatedAt` and `passwordChangedAt` of another password manager. Each must be between the year 2000 and now.
- Items stored before these fields existed get the time of the server upgrade.

### SSO login reminders

Clients can save a passwordless SSO login reminder as a `note` item. Before encryption, its `data` is JSON with `text` set to an empty string, `ssoOnly` set to `true`, and `sso` set to the provider name. The website is stored in `website`, the optional account email or username in `username`, and any extra note in `message`. The server stores these fields as encrypted values and does not learn the provider. No database migration or new API endpoint is needed.

### Vault index

The vault index lets a device notice when the server leaves out an item, brings back an older copy of one or changes one. The client builds it: a short hash of every encrypted item with its three times, encrypted with the vault key. The server only stores it and can not read it.

- `GET /passwords` answers `{ passwords, index }`. `index` is `{ data, revision }`, or `null` while the account has none. The passwords and the index are read together, so they always belong to the same state of the vault.
- Every change to the vault (`POST`, `PUT` and `DELETE /passwords/{id}`, `PATCH`, `DELETE /passwords`, `POST /passwords/import` and `PUT /account/master-password`) sends `index: { data, revision }` with the new encrypted index and the revision it was built on. `DELETE /passwords/{id}` takes it as its JSON body.
- The server applies the change and the new index together, and the revision grows by one. When the revision sent is no longer the current one, nothing changes and the answer is `409 VAULT_INDEX_CHANGED`. The client then loads the vault again, applies its change to the new state and retries.
- `PUT /passwords/index` saves an index without changing items: the first index of an account (with revision `0`), or a new one after the owner accepted the vault as the server has it. It answers with the new `revision`.
- Once an account has an index, changes without one are refused with `409 CLIENT_UPDATE_REQUIRED`, and the legacy API answers error `37`, so an older client can not change the vault without updating the index. Reading still works.

## Sharing

Sharing is end-to-end encrypted, and the server never sees a folder key or a shared item. Clients do all the cryptography and verify everything the server returns. The server only stores the data and enforces roles and versions as an extra safeguard.

| Request                                           | Purpose                                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET`, `PUT`, `DELETE /sharing/identity`          | Your sharing keys. Setting up and removing them needs the master password.                             |
| `PUT /sharing/state`                              | Your encrypted sharing state: verified contacts and the last versions you saw. The revision must grow. |
| `GET /sharing/identities/{username}`              | Someone's public keys, to verify with their contact code                                               |
| `GET`, `POST /sharing/folders`                    | Your shared folders and invitations, or a new folder                                                   |
| `GET`, `PUT`, `DELETE /sharing/folders/{id}`      | A folder with its members and items, a change of members or key, or deleting it                        |
| `POST /sharing/folders/{id}/accept`               | Accept an invitation                                                                                   |
| `DELETE /sharing/folders/{id}/membership`         | Leave a folder                                                                                         |
| `POST /sharing/folders/{id}/items`                | Add an item                                                                                            |
| `PUT`, `DELETE /sharing/folders/{id}/items/{uid}` | Change or delete an item                                                                               |

- Every account gets a hybrid Ed25519 + ML-DSA-87 signing key and an X-Wing (X25519 + ML-KEM-768) encryption key. The secret keys are stored encrypted with the vault key.
- Every signature carries an Ed25519 and an ML-DSA-87 part, and clients accept it only when both verify. The server checks sizes: signing keys are 2,624 bytes and signatures 4,691 bytes, both base64 encoded. This is sharing version 2. Version 1, which used Ed25519 alone, is refused.
- People verify each other with a 30 digit contact code or a QR code before sharing.
- The folder owner signs the member list. Each member receives the folder key encrypted for their verified key, signed by the owner.
- Every item is signed by its author. Owners and editors can change items after accepting the folder, viewers can only read.
- Member lists and items carry revisions that must grow by one. Removing a member needs a new epoch: a new folder key, sent together with every item encrypted again.
- Shared items count toward the folder owner's item limit. An owner can have at most 100 shared folders with up to 100 members each.
- Changing the master password must include the sharing secrets and state encrypted with the new key (`SHARING_NOT_SENT` otherwise).

## Confirming the master password

Deleting the account, deleting every password, changing the master password, adding a second factor and removing one need the master password again. Send its authentication hash as `password` in the body. For adding a security key, send it to `POST /account/security-keys/options`.

## Two factor authentication

| Request                                                                   | Purpose                                         |
| ------------------------------------------------------------------------- | ----------------------------------------------- |
| `POST /account/totp`, then `POST /account/totp/confirm`                   | Set up an authenticator app with its first code |
| `POST /account/yubikeys`                                                  | Link a YubiKey with one of its codes            |
| `POST /account/security-keys/options`, then `POST /account/security-keys` | Register a security key or passkey              |
| `GET /account/security-keys`, `PATCH /account/security-keys/{id}`         | List and rename security keys                   |
| `POST /account/backup-codes`                                              | Replace the backup codes                        |

Setting up the first second factor answers with ten `backupCodes` like `4k7m-9qx2-h3vd`. Each code signs in once, and dashes and capitals do not matter. Six digit codes from older servers keep working. Removing the last second factor removes the backup codes as well.
