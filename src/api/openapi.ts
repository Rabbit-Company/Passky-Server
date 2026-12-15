import { config } from "../config.ts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: unknown) => ({ content: { "application/json": { schema } } });
const body = (schema: unknown) => ({ required: true, ...json(schema) });
const ok = (description: string, schema?: unknown) => ({ description, ...(schema ? json(schema) : {}) });
const errors = (...codes: string[]) => Object.fromEntries(codes.map((code) => [code, { $ref: `#/components/responses/${code}` }]));
const secured = [{ session: [] }];

const string = { type: "string" };
const nullableString = { type: ["string", "null"] };
const encrypted = { type: "string", description: "Value encrypted on the device. The server never sees the plain text." };
const passwordHash = { type: "string", pattern: "^[a-z0-9]{128}$", description: "Authentication hash derived from the master password on the device." };
const confirm = { type: "object", required: ["password"], properties: { password: passwordHash } };

const entryProperties = {
	website: encrypted,
	username: encrypted,
	password: encrypted,
	message: encrypted,
	folder: { ...encrypted, default: "" },
	favorite: { ...encrypted, default: "" },
	otp: { ...encrypted, default: "" },
	kind: { ...encrypted, default: "", description: "Encrypted item type. Empty means a login." },
	data: {
		...encrypted,
		default: "",
		maxLength: 140000,
		description: "Encrypted item content, for example an SSH or PGP key, or an SSO reminder stored as a note.",
	},
};

const timeProperties = {
	createdAt: { type: "string", format: "date-time" },
	updatedAt: { type: "string", format: "date-time" },
	passwordChangedAt: { type: "string", format: "date-time" },
};

const indexUpdate = {
	type: "object",
	required: ["data", "revision"],
	description:
		"The new encrypted vault index and the revision the change is based on. Required once an account has an index. The change is refused with VAULT_INDEX_CHANGED when the revision is no longer the current one.",
	properties: { data: { ...encrypted, maxLength: 8000000 }, revision: { type: "integer", minimum: 0 } },
};
const withIndex = { type: "object", properties: { index: indexUpdate } };

const idParameter = (description: string) => [{ name: "id", in: "path", required: true, description, schema: string }];

export const openApiDocument = {
	openapi: "3.1.0",
	info: {
		title: "Passky Server API",
		version: config.version,
		description:
			"Every vault field is encrypted by the client before it is sent. Errors always have the shape { error: { code, message, details } } and the code is stable, so clients can react to it while showing the message to people.",
	},
	servers: [{ url: "/api/v1" }],
	components: {
		securitySchemes: {
			session: {
				type: "http",
				scheme: "bearer",
				description:
					"Token from POST /sessions. New sessions are bound to the sign-in IP. They end after 4 hours without requests and after 24 hours at most, or for device-bound app and extension sessions after 14 days without requests and after 30 days at most. A session started with a deviceKey also needs a Passky-Proof header with an HMAC-SHA-512 proof on every request, see docs/api.md.",
			},
		},
		schemas: {
			Error: {
				type: "object",
				required: ["error"],
				properties: { error: { type: "object", required: ["code", "message"], properties: { code: string, message: string, details: { type: "object" } } } },
			},
			Entry: {
				type: "object",
				required: ["id", ...Object.keys(entryProperties)],
				properties: {
					id: { type: "integer" },
					...entryProperties,
					createdAt: { type: "string", format: "date-time", nullable: true, description: "When the item was stored." },
					updatedAt: { type: "string", format: "date-time", nullable: true, description: "When any field last changed." },
					passwordChangedAt: {
						type: "string",
						format: "date-time",
						nullable: true,
						description: "When the password or key data last changed. A master password change does not count.",
					},
				},
			},
			ImportEntry: {
				allOf: [
					ref("EntryInput"),
					{
						type: "object",
						properties: {
							createdAt: { type: "string", format: "date-time", description: "Original creation time, between 2000 and now." },
							updatedAt: { type: "string", format: "date-time" },
							passwordChangedAt: { type: "string", format: "date-time" },
						},
					},
				],
			},
			EntryInput: { type: "object", required: ["website", "username", "password", "message"], properties: entryProperties },
			EntryWrite: {
				allOf: [
					ref("EntryInput"),
					{
						type: "object",
						description: "Clients that keep a vault index send the item's times, and the server stores them as sent.",
						properties: { ...timeProperties, index: indexUpdate },
					},
				],
			},
			VaultIndex: {
				type: ["object", "null"],
				description: "The encrypted vault index, or null when the account has none yet.",
				properties: { data: encrypted, revision: { type: "integer", minimum: 1 } },
			},
			Account: {
				type: "object",
				properties: {
					username: string,
					email: string,
					kdf: { ...nullableString, description: "Argon2id parameters, or null for accounts that still use the original key derivation." },
					created: string,
					passwords: { type: "object", properties: { count: { type: "integer" }, max: { type: ["integer", "null"] } } },
					premiumExpires: nullableString,
					secondFactor: {
						type: "object",
						properties: {
							totp: { type: "boolean" },
							yubikeys: { type: "array", items: string },
							securityKeys: { type: "integer" },
							backupCodes: { type: "integer" },
						},
					},
				},
			},
			Session: {
				type: "object",
				properties: {
					token: string,
					expiresAt: { type: "string", format: "date-time" },
					deviceBound: { type: "boolean", description: "Present and true when the session is bound to the deviceKey sent at sign in." },
					ipBound: { type: "boolean", description: "Present and false when the session asked to keep working on other networks." },
					serverTime: { type: "integer", description: "Server time in milliseconds, to make proofs against. Only for device-bound sessions." },
					deviceCiphertext: {
						type: "string",
						description:
							"The server's X448 public key followed by the ML-KEM-1024 ciphertext, base64url. The client derives the session's MAC key from it. Only at sign in.",
					},
				},
			},
			SecurityKey: {
				type: "object",
				properties: { id: string, name: string, transports: { type: "array", items: string }, created: string, lastUsed: nullableString },
			},
			BackupCodes: {
				type: "object",
				properties: {
					backupCodes: {
						type: ["array", "null"],
						items: string,
						description: "New backup codes like 4k7m-9qx2-h3vd, or null when the existing ones stay valid. Dashes and capitals do not matter when signing in.",
					},
				},
			},
			IdentityBundle: {
				type: "object",
				required: ["version", "username", "signingKey", "encryptionKey"],
				properties: {
					version: { const: 2 },
					username: string,
					signingKey: {
						...string,
						description: "Hybrid Ed25519 + ML-DSA-87 public key in base64: the 32 byte Ed25519 key followed by the 2,592 byte ML-DSA-87 key.",
					},
					encryptionKey: { ...string, description: "X-Wing (X25519 + ML-KEM-768) public key in base64." },
				},
			},
			Contact: {
				type: "object",
				properties: {
					bundle: ref("IdentityBundle"),
					signature: {
						...string,
						description:
							"The bundle signed by its own signing key: a 64 byte Ed25519 signature followed by a 4,627 byte ML-DSA-87 signature. Clients verify both and compare the contact code with the person.",
					},
				},
			},
			SignedManifest: {
				type: "object",
				description: "The member list, signed by the folder owner. Clients verify the signature against the owner they verified.",
				properties: {
					manifest: {
						type: "object",
						properties: {
							version: { const: 2 },
							folderId: string,
							revision: { type: "integer" },
							epoch: { type: "integer" },
							owner: string,
							members: {
								type: "array",
								items: { type: "object", properties: { username: string, signingKey: string, role: { enum: ["owner", "editor", "viewer"] } } },
							},
							previous: nullableString,
						},
					},
					signature: string,
				},
			},
			Grant: {
				type: "object",
				description: "The folder key encrypted for one member with X-Wing and signed by the owner.",
				properties: { folderId: string, epoch: { type: "integer" }, recipient: string, sender: string, ciphertext: string, key: encrypted, signature: string },
			},
			SharedItem: {
				type: "object",
				description: "An item encrypted with the folder key and signed by its author.",
				properties: {
					uid: string,
					folderId: string,
					epoch: { type: "integer" },
					revision: { type: "integer" },
					author: string,
					entry: ref("EntryInput"),
					signature: string,
				},
			},
			SharedFolder: {
				type: "object",
				properties: {
					folderId: string,
					owner: string,
					manifest: ref("SignedManifest"),
					name: encrypted,
					revision: { type: "integer" },
					epoch: { type: "integer" },
					role: { enum: ["owner", "editor", "viewer"] },
					accepted: { type: "boolean" },
					grant: { anyOf: [ref("Grant"), { type: "null" }] },
				},
			},
		},
		responses: Object.fromEntries(
			[
				["400", "The body is not valid JSON. Code INVALID_JSON."],
				[
					"401",
					"Sign in again (UNAUTHORIZED), the login is wrong (INVALID_CREDENTIALS) or a second factor is needed (SECOND_FACTOR_REQUIRED, INVALID_SECOND_FACTOR).",
				],
				["403", "The master password is wrong (INVALID_PASSWORD), the account is full (PASSWORD_LIMIT_REACHED) or the server is full (SERVER_FULL)."],
				["404", "The resource does not exist. Code NOT_FOUND."],
				["409", "The request conflicts with the current state. The code says how."],
				["415", "Send application/json. Code UNSUPPORTED_MEDIA_TYPE."],
				["422", "A field is invalid. Code VALIDATION_FAILED with details.field."],
				["429", "Too many requests. Code RATE_LIMITED. Wait for the Retry-After seconds."],
				["503", "The feature is disabled on this server."],
			].map(([status, description]) => [status, { description, ...json(ref("Error")) }]),
		),
	},
	paths: {
		"/server": { get: { summary: "Server details and features", responses: { 200: ok("Server details"), ...errors("429") } } },
		"/accounts": {
			post: {
				summary: "Create an account",
				requestBody: body({
					type: "object",
					required: ["username", "email", "password", "kdf"],
					properties: {
						username: string,
						email: string,
						password: passwordHash,
						kdf: { type: "string", example: "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA" },
					},
				}),
				responses: { 201: ok("Account created"), ...errors("403", "409", "415", "422", "429") },
			},
		},
		"/accounts/{username}/kdf": {
			get: {
				summary: "Key derivation parameters needed before signing in",
				description:
					"Unknown usernames get stable parameters that look like those of a new account, so the answer does not reveal which accounts exist. null means the account still uses the original key derivation.",
				parameters: [{ name: "username", in: "path", required: true, schema: string }],
				responses: { 200: ok("Parameters", { type: "object", properties: { kdf: nullableString } }), ...errors("422", "429") },
			},
		},
		"/accounts/username-reminder": {
			post: {
				summary: "Email the usernames registered with an address",
				description: "Always answers 202 so it does not reveal which addresses have accounts.",
				requestBody: body({ type: "object", required: ["email"], properties: { email: string } }),
				responses: { 202: ok("Accepted"), ...errors("422", "429", "503") },
			},
		},
		"/sessions": {
			get: {
				summary: "Active sessions",
				security: secured,
				responses: { 200: ok("Sessions", { type: "object", properties: { sessions: { type: "array", items: { type: "object" } } } }), ...errors("401") },
			},
			post: {
				summary: "Sign in",
				description:
					"Send username and password first. Accounts with two factor authentication answer 401 SECOND_FACTOR_REQUIRED with the available methods and, for security keys, the WebAuthn request options. Repeat the request with one of otp, backupCode or securityKey. After 10 wrong second factors the account answers 429 for an hour. Every code works only once.",
				requestBody: body({
					type: "object",
					required: ["username", "password"],
					properties: {
						username: string,
						password: passwordHash,
						otp: { type: "string", description: "Authenticator app code or YubiKey OTP." },
						backupCode: string,
						securityKey: { type: "object", description: "WebAuthn authentication response." },
						deviceKey: {
							type: "string",
							description:
								"X448 public key followed by an ML-KEM-1024 encapsulation key, base64url. Binds the session to the device: every request must then carry a Passky-Proof header made with the MAC key both sides derive.",
						},
						ipBound: {
							type: "boolean",
							description:
								"Send false with a deviceKey to keep an app or extension session working when the device changes networks. Defaults to true. Ignored without a deviceKey.",
						},
					},
				}),
				responses: {
					201: ok("Signed in", { allOf: [ref("Session"), { type: "object", properties: { account: ref("Account") } }] }),
					...errors("401", "415", "422", "429"),
				},
			},
			delete: { summary: "Sign out on every device", security: secured, responses: { 204: ok("Signed out"), ...errors("401") } },
		},
		"/sessions/current": {
			delete: { summary: "Sign out", security: secured, responses: { 204: ok("Signed out"), ...errors("401") } },
			patch: {
				summary: "Label this session or bind it to the current IP",
				description:
					"Send client and version to label the session. Send ipBound true to bind the session to the IP of this request. ipBound false answers 422.",
				security: secured,
				requestBody: body({ type: "object", properties: { client: string, version: string, ipBound: { type: "boolean", enum: [true] } } }),
				responses: { 204: ok("Saved"), ...errors("401", "422") },
			},
		},
		"/sessions/{id}": {
			delete: {
				summary: "Revoke one session",
				security: secured,
				parameters: idParameter("Session id."),
				responses: { 204: ok("Revoked"), ...errors("401", "404") },
			},
		},
		"/account": {
			get: { summary: "The signed in account", security: secured, responses: { 200: ok("Account", ref("Account")), ...errors("401") } },
			delete: {
				summary: "Delete the account and every password",
				security: secured,
				requestBody: body(confirm),
				responses: { 204: ok("Deleted"), ...errors("401", "403", "422") },
			},
		},
		"/account/master-password": {
			put: {
				summary: "Change the master password or upgrade the key derivation",
				description:
					"Every stored password must be sent again, encrypted with the new key, including kind and data. All sessions end and a new one is returned. Accounts with a vault index also send a new index sealed with the new key.",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["password", "newPassword", "kdf", "passwords"],
					properties: { password: passwordHash, newPassword: passwordHash, kdf: string, passwords: { type: "array", items: ref("Entry") }, index: indexUpdate },
				}),
				responses: { 200: ok("Changed", ref("Session")), ...errors("401", "403", "409", "422") },
			},
		},
		"/account/license": {
			post: {
				summary: "Redeem a premium license",
				security: secured,
				requestBody: body({ type: "object", required: ["license"], properties: { license: string } }),
				responses: { 200: ok("Account", ref("Account")), ...errors("401", "409", "422") },
			},
		},
		"/account/totp": {
			post: {
				summary: "Start setting up an authenticator app",
				security: secured,
				requestBody: body(confirm),
				responses: {
					200: ok("Secret to show as a QR code", { type: "object", properties: { secret: string, uri: string } }),
					...errors("401", "403", "409", "422"),
				},
			},
			delete: {
				summary: "Remove the authenticator app",
				security: secured,
				requestBody: body(confirm),
				responses: { 204: ok("Removed"), ...errors("401", "403", "404") },
			},
		},
		"/account/totp/confirm": {
			post: {
				summary: "Finish setting up an authenticator app with its first code",
				security: secured,
				requestBody: body({ type: "object", required: ["code"], properties: { code: string } }),
				responses: { 200: ok("Enabled", ref("BackupCodes")), ...errors("401", "409", "422") },
			},
		},
		"/account/yubikeys": {
			post: {
				summary: "Link a YubiKey",
				security: secured,
				requestBody: body({ type: "object", required: ["password", "otp"], properties: { password: passwordHash, otp: string } }),
				responses: {
					201: ok("Linked", { allOf: [ref("BackupCodes"), { type: "object", properties: { id: string } }] }),
					...errors("401", "403", "409", "422"),
				},
			},
		},
		"/account/yubikeys/{id}": {
			delete: {
				summary: "Unlink a YubiKey",
				security: secured,
				parameters: idParameter("The first 12 characters of the YubiKey OTP."),
				requestBody: body(confirm),
				responses: { 204: ok("Unlinked"), ...errors("401", "403", "404") },
			},
		},
		"/account/backup-codes": {
			post: {
				summary: "Replace the backup codes",
				security: secured,
				requestBody: body(confirm),
				responses: { 200: ok("New codes", ref("BackupCodes")), ...errors("401", "403", "409") },
			},
		},
		"/account/security-keys/options": {
			post: {
				summary: "WebAuthn options for registering a security key",
				security: secured,
				requestBody: body(confirm),
				responses: { 200: ok("PublicKeyCredentialCreationOptions as JSON"), ...errors("401", "403", "409", "422", "503") },
			},
		},
		"/account/security-keys": {
			get: {
				summary: "Registered security keys",
				security: secured,
				responses: { 200: ok("Keys", { type: "object", properties: { securityKeys: { type: "array", items: ref("SecurityKey") } } }), ...errors("401") },
			},
			post: {
				summary: "Register a security key",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["name", "credential"],
					properties: { name: string, credential: { type: "object", description: "WebAuthn registration response." } },
				}),
				responses: {
					201: ok("Registered", { allOf: [ref("BackupCodes"), { type: "object", properties: { securityKey: ref("SecurityKey") } }] }),
					...errors("401", "409", "422", "503"),
				},
			},
		},
		"/account/security-keys/{id}": {
			patch: {
				summary: "Rename a security key",
				security: secured,
				parameters: idParameter("Security key id."),
				requestBody: body({ type: "object", required: ["name"], properties: { name: string } }),
				responses: { 200: ok("Renamed", ref("SecurityKey")), ...errors("401", "404", "422") },
			},
			delete: {
				summary: "Remove a security key",
				security: secured,
				parameters: idParameter("Security key id."),
				requestBody: body(confirm),
				responses: { 204: ok("Removed"), ...errors("401", "403", "404") },
			},
		},
		"/passwords": {
			get: {
				summary: "Every stored password",
				security: secured,
				parameters: [
					{
						name: "since",
						in: "query",
						required: false,
						schema: { type: "integer", minimum: 0 },
						description: "Return only a revision when an indexed vault has not changed.",
					},
					{
						name: "check",
						in: "query",
						required: false,
						schema: { type: "string", enum: ["1"] },
						description: "With since, return only the revision even when it changed. The client can then load the vault once.",
					},
				],
				responses: {
					200: ok("Passwords or revision", {
						oneOf: [
							{ type: "object", properties: { passwords: { type: "array", items: ref("Entry") }, index: ref("VaultIndex") } },
							{ type: "object", properties: { unchanged: { type: "boolean" }, revision: { type: "integer" } } },
						],
					}),
					...errors("401"),
				},
			},
			post: {
				summary: "Store a password",
				security: secured,
				requestBody: body(ref("EntryWrite")),
				responses: { 201: ok("Stored", ref("Entry")), ...errors("401", "403", "409", "422") },
			},
			patch: {
				summary: "Change fields of several passwords at once",
				description: "All changes are applied together or none are.",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["passwords"],
					properties: {
						passwords: {
							type: "array",
							items: { type: "object", required: ["id"], properties: { id: { type: "integer" }, ...entryProperties, ...timeProperties } },
						},
						index: indexUpdate,
					},
				}),
				responses: { 204: ok("Changed"), ...errors("401", "409", "422") },
			},
			delete: {
				summary: "Delete every password",
				security: secured,
				requestBody: body({ ...confirm, properties: { ...confirm.properties, index: indexUpdate } }),
				responses: { 204: ok("Deleted"), ...errors("401", "403", "409", "422") },
			},
		},
		"/passwords/index": {
			put: {
				summary: "Save the vault index without changing items",
				description: "Used for an account's first index, and after the owner accepted the vault as the server has it.",
				security: secured,
				requestBody: body({ type: "object", required: ["index"], properties: { index: indexUpdate } }),
				responses: { 200: ok("Saved", { type: "object", properties: { revision: { type: "integer" } } }), ...errors("401", "409", "422") },
			},
		},
		"/passwords/import": {
			post: {
				summary: "Store many passwords at once",
				description: "Either every password is stored or, when one is invalid, none are.",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["passwords"],
					properties: { passwords: { type: "array", items: ref("ImportEntry") }, index: indexUpdate },
				}),
				responses: { 201: ok("Stored", { type: "object", properties: { imported: { type: "integer" } } }), ...errors("401", "403", "409", "422") },
			},
		},
		"/passwords/{id}": {
			get: {
				summary: "One password",
				security: secured,
				parameters: idParameter("Password id."),
				responses: { 200: ok("Password", ref("Entry")), ...errors("401", "404") },
			},
			put: {
				summary: "Replace a password",
				security: secured,
				parameters: idParameter("Password id."),
				requestBody: body(ref("EntryWrite")),
				responses: { 200: ok("Replaced", ref("Entry")), ...errors("401", "404", "409", "422") },
			},
			delete: {
				summary: "Delete a password",
				security: secured,
				parameters: idParameter("Password id."),
				requestBody: { required: false, ...json(withIndex) },
				responses: { 204: ok("Deleted"), ...errors("401", "404", "409", "422") },
			},
		},
		"/sharing/identity": {
			get: {
				summary: "Your sharing identity with its encrypted secret keys and sharing state",
				security: secured,
				responses: { 200: ok("Identity"), ...errors("401", "404") },
			},
			put: {
				summary: "Set up sharing",
				description: "Needs the master password. Can be done once. Delete the identity first to start again.",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["password", "bundle", "signature", "secrets"],
					properties: { password: passwordHash, bundle: ref("IdentityBundle"), signature: string, secrets: encrypted },
				}),
				responses: { 201: ok("Created", ref("Contact")), ...errors("401", "403", "409", "422") },
			},
			delete: {
				summary: "Stop sharing: removes the identity, owned folders and memberships",
				security: secured,
				requestBody: body(confirm),
				responses: { 204: ok("Removed"), ...errors("401", "403") },
			},
		},
		"/sharing/state": {
			put: {
				summary: "Save the encrypted sharing state",
				description: "Verified contacts and the last versions seen. The revision must grow.",
				security: secured,
				requestBody: body({ type: "object", required: ["state", "revision"], properties: { state: encrypted, revision: { type: "integer" } } }),
				responses: { 204: ok("Saved"), ...errors("401", "409", "422") },
			},
		},
		"/sharing/identities/{username}": {
			get: {
				summary: "The public sharing keys of a user",
				security: secured,
				parameters: [{ name: "username", in: "path", required: true, schema: string }],
				responses: { 200: ok("Contact", ref("Contact")), ...errors("401", "404", "422", "429") },
			},
		},
		"/sharing/folders": {
			get: {
				summary: "Shared folders you belong to, invitations included",
				security: secured,
				responses: { 200: ok("Folders", { type: "object", properties: { folders: { type: "array", items: ref("SharedFolder") } } }), ...errors("401") },
			},
			post: {
				summary: "Create a shared folder",
				security: secured,
				requestBody: body({
					type: "object",
					required: ["manifest", "name", "grants"],
					properties: { manifest: ref("SignedManifest"), name: encrypted, grants: { type: "array", items: ref("Grant") } },
				}),
				responses: { 201: ok("Created", ref("SharedFolder")), ...errors("401", "403", "409", "422") },
			},
		},
		"/sharing/folders/{id}": {
			get: {
				summary: "A shared folder with its members and items",
				security: secured,
				parameters: idParameter("Folder id."),
				responses: { 200: ok("Folder"), ...errors("401", "404") },
			},
			put: {
				summary: "Change members, roles or the folder key",
				description:
					"Owner only. The revision grows by one. A new epoch replaces the folder key and must include every item encrypted again. Removing a member needs a new epoch.",
				security: secured,
				parameters: idParameter("Folder id."),
				requestBody: body({
					type: "object",
					required: ["manifest", "grants"],
					properties: {
						manifest: ref("SignedManifest"),
						name: encrypted,
						grants: { type: "array", items: ref("Grant") },
						items: { type: "array", items: ref("SharedItem") },
					},
				}),
				responses: { 200: ok("Changed", ref("SharedFolder")), ...errors("401", "403", "404", "409", "422") },
			},
			delete: {
				summary: "Delete a shared folder (owner only)",
				security: secured,
				parameters: idParameter("Folder id."),
				responses: { 204: ok("Deleted"), ...errors("401", "403", "404") },
			},
		},
		"/sharing/folders/{id}/accept": {
			post: {
				summary: "Accept an invitation",
				security: secured,
				parameters: idParameter("Folder id."),
				responses: { 204: ok("Accepted"), ...errors("401", "404") },
			},
		},
		"/sharing/folders/{id}/membership": {
			delete: {
				summary: "Leave a shared folder",
				security: secured,
				parameters: idParameter("Folder id."),
				responses: { 204: ok("Left"), ...errors("401", "404", "409") },
			},
		},
		"/sharing/folders/{id}/items": {
			post: {
				summary: "Add an item (editors and owner)",
				security: secured,
				parameters: idParameter("Folder id."),
				requestBody: body({ type: "object", required: ["item"], properties: { item: ref("SharedItem") } }),
				responses: { 201: ok("Added", ref("SharedItem")), ...errors("401", "403", "404", "409", "422") },
			},
		},
		"/sharing/folders/{id}/items/{uid}": {
			put: {
				summary: "Change an item (editors and owner). The revision grows by one.",
				security: secured,
				parameters: [...idParameter("Folder id."), { name: "uid", in: "path", required: true, schema: string }],
				requestBody: body({ type: "object", required: ["item"], properties: { item: ref("SharedItem") } }),
				responses: { 200: ok("Changed", ref("SharedItem")), ...errors("401", "403", "404", "409", "422") },
			},
			delete: {
				summary: "Delete an item (editors and owner)",
				security: secured,
				parameters: [...idParameter("Folder id."), { name: "uid", in: "path", required: true, schema: string }],
				responses: { 204: ok("Deleted"), ...errors("401", "403", "404") },
			},
		},
	},
} as const;
