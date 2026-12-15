import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { clientHash, config, createFixture, encryptedValue, expectError, otherClientHash, otherEncryptedValue, type Fixture } from "./helpers.ts";
import { DEVICE_KEY_CHARACTERS, toBase64Url } from "../src/api/device-proof.ts";
import { entry, kdf, proofFor, testDevice, v1Client } from "./support/v1.ts";

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;

beforeEach(async () => {
	fixture = await createFixture();
	api = v1Client(fixture);
});

afterEach(async () => {
	await fixture.close();
});

describe("conventions", () => {
	test("describes the server and its features", async () => {
		await api.register();
		const response = await api.request("GET", "/server");

		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			version: config.version,
			accounts: { count: 1 },
			passwords: { count: 0 },
			features: { securityKeys: false, usernameReminder: false },
		});
	});

	test("serves an OpenAPI document that lists every route", async () => {
		const { routes } = await import("../src/api/index.ts");
		const response = await api.request("GET", "/openapi.json");

		expect(response.status).toBe(200);
		expect(response.body.openapi).toBe("3.1.0");
		expect(response.body.info.version).toBe(config.version);

		for (const [method, path] of routes) {
			if (path === "/openapi.json") continue;
			const documented = response.body.paths[path.replace(/:([a-z]+)/g, "{$1}")];
			expect({ path, method, documented: Boolean(documented?.[method]) }).toEqual({ path, method, documented: true });
		}
	});

	test("answers unknown endpoints and methods with JSON errors", async () => {
		api.expectFailure(await api.request("GET", "/nothing-here"), 404, "NOT_FOUND");
		api.expectFailure(await api.request("PUT", "/sessions"), 404, "NOT_FOUND");
		api.expectFailure(await api.request("GET", ""), 404, "NOT_FOUND");
	});

	test("sends security headers and never lets responses be cached", async () => {
		const response = await api.request("GET", "/server");

		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("content-type")).toStartWith("application/json");
	});

	test("allows cross origin clients to use every method and read Retry-After", async () => {
		const response = await fixture.app.handle(
			new Request("http://passky.test/api/v1/passwords/1", {
				method: "OPTIONS",
				headers: {
					origin: "https://vault.passky.org",
					"access-control-request-method": "DELETE",
					"access-control-request-headers": "authorization,content-type",
				},
			}),
		);

		expect(response.headers.get("access-control-allow-origin")).toBe("*");
		expect(response.headers.get("access-control-allow-methods")).toContain("DELETE");
		expect(response.headers.get("access-control-allow-methods")).toContain("PATCH");
		expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");

		for (const path of ["/api/v1/server", "/api/v1/account", "/api/v1/missing"]) {
			const actual = await fixture.app.handle(new Request(`http://passky.test${path}`, { headers: { origin: "https://vault.passky.org" } }));
			expect(actual.headers.get("access-control-allow-origin")).toBe("*");
			expect(actual.headers.get("access-control-expose-headers")).toContain("Retry-After");
			expect(actual.headers.get("cache-control")).toBe("no-store");
		}
	});

	test("requires JSON bodies", async () => {
		api.expectFailure(
			await api.request("POST", "/accounts", { raw: "username=testuser", headers: { "content-type": "application/x-www-form-urlencoded" } }),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
		api.expectFailure(await api.request("POST", "/accounts", { raw: "{broken", headers: { "content-type": "application/json" } }), 400, "INVALID_JSON");
		api.expectFailure(await api.request("POST", "/accounts", { raw: "[1,2]", headers: { "content-type": "application/json" } }), 400, "INVALID_JSON");
		api.expectFailure(await api.request("POST", "/accounts", { raw: "null", headers: { "content-type": "application/json" } }), 400, "INVALID_JSON");
	});

	test("names the invalid field", async () => {
		const valid = { username: "testuser", email: "testuser@example.com", password: clientHash, kdf };

		for (const [field, value] of [
			["username", "short"],
			["username", "with space"],
			["email", "not-an-email"],
			["password", "a".repeat(127)],
			["password", 12],
			["kdf", "$argon2id$v=19$m=1024,t=1,p=1$c29tZXNhbHRzb21lc2FsdA"],
			["kdf", undefined],
		] as const) {
			const error = api.expectFailure(await api.request("POST", "/accounts", { body: { ...valid, [field]: value } }), 422, "VALIDATION_FAILED");
			expect(error.details).toEqual({ field });
		}
	});
});

describe("accounts", () => {
	test("creates accounts with lower case usernames and email addresses", async () => {
		const response = await api.request("POST", "/accounts", { body: { username: "TestUser", email: "Me@Example.com", password: clientHash, kdf } });

		expect(response.status).toBe(201);
		expect(response.body).toEqual({ username: "testuser" });

		const user = await fixture.database.findUser("testuser");
		expect(user?.email).toBe("me@example.com");
		expect(user?.kdf).toBe(kdf);
		expect(user?.password).toStartWith("$argon2id$");
		expect(user?.password).not.toContain(clientHash);
	});

	test("refuses taken usernames in any letter case", async () => {
		await api.register();
		api.expectFailure(
			await api.request("POST", "/accounts", { body: { username: "TESTUSER", email: "x@example.com", password: clientHash, kdf } }),
			409,
			"USERNAME_TAKEN",
		);
	});

	test("refuses new accounts when the server is full", async () => {
		const max = config.account.maxAccounts;
		(config.account as { maxAccounts: number }).maxAccounts = 1;

		try {
			await api.register("firstuser");
			api.expectFailure(
				await api.request("POST", "/accounts", { body: { username: "seconduser", email: "s@example.com", password: clientHash, kdf } }),
				403,
				"SERVER_FULL",
			);
		} finally {
			(config.account as { maxAccounts: number }).maxAccounts = max;
		}
	});

	test("returns key derivation parameters without revealing which usernames exist", async () => {
		await api.register();
		await fixture.createAccount("legacyuser");

		expect((await api.request("GET", "/accounts/TestUser/kdf")).body).toEqual({ kdf });
		expect((await api.request("GET", "/accounts/legacyuser/kdf")).body).toEqual({ kdf: null });
		const decoy = (await api.request("GET", "/accounts/nobodyhere/kdf")).body.kdf;
		expect(decoy).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}$/);
		expect((await api.request("GET", "/accounts/NobodyHere/kdf")).body.kdf).toBe(decoy);
		expect((await api.request("GET", "/accounts/someoneelse/kdf")).body.kdf).not.toBe(decoy);
		api.expectFailure(await api.request("GET", "/accounts/bad!/kdf"), 422, "VALIDATION_FAILED");
	});

	test("reports when username reminders are disabled", async () => {
		api.expectFailure(await api.request("POST", "/accounts/username-reminder", { body: { email: "testuser@example.com" } }), 503, "MAIL_DISABLED");
	});
});

describe("sessions", () => {
	test("signs in and returns the account", async () => {
		await api.register();
		const response = await api.request("POST", "/sessions", { body: { username: "TestUser", password: clientHash } });

		expect(response.status).toBe(201);
		expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(Date.parse(response.body.expiresAt)).toBeGreaterThan(Date.now());
		expect(response.body.account).toEqual({
			username: "testuser",
			email: "testuser@example.com",
			kdf,
			created: expect.any(String),
			passwords: { count: 0, max: config.account.maxPasswords },
			premiumExpires: null,
			secondFactor: { totp: false, yubikeys: [], securityKeys: 0, backupCodes: 0 },
		});
	});

	test("answers the same way for unknown users and wrong passwords", async () => {
		await api.register();

		const wrong = api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: otherClientHash } }),
			401,
			"INVALID_CREDENTIALS",
		);
		const unknown = api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "nobodyhere", password: clientHash } }),
			401,
			"INVALID_CREDENTIALS",
		);

		expect(unknown).toEqual(wrong);
	});

	test("rejects missing, malformed, unknown and revoked tokens", async () => {
		const token = await api.signedInAccount();

		api.expectFailure(await api.request("GET", "/account"), 401, "UNAUTHORIZED");
		api.expectFailure(await api.request("GET", "/account", { token: "x".repeat(43) }), 401, "UNAUTHORIZED");
		api.expectFailure(await api.request("GET", "/account", { token: "short" }), 401, "UNAUTHORIZED");
		api.expectFailure(await api.request("GET", "/account", { headers: { authorization: `Basic ${token}` } }), 401, "UNAUTHORIZED");

		const unauthorized = await api.request("GET", "/account");
		expect(unauthorized.headers.get("www-authenticate")).toBe("Bearer");

		expect((await api.request("GET", "/account", { token })).status).toBe(200);
		expect((await api.request("DELETE", "/sessions/current", { token })).status).toBe(204);
		api.expectFailure(await api.request("GET", "/account", { token }), 401, "UNAUTHORIZED");
	});

	test("binds new sessions to the sign in IP", async () => {
		const token = await api.signedInAccount();

		expect((await api.request("GET", "/account", { token })).status).toBe(200);
		api.expectFailure(await api.request("GET", "/account", { token, ip: "203.0.113.99" }), 401, "UNAUTHORIZED");
	});

	test("knows every Passky client by name", async () => {
		await api.register();
		for (const client of ["web", "chromium-extension", "firefox-extension", "safari-extension", "android", "windows", "linux", "macos", "ios"]) {
			const { token } = await api.signInBound();
			expect((await api.request("PATCH", "/sessions/current", { token, body: { client, version: "10.7.0" } })).status).toBe(204);
			const current = (await api.request("GET", "/sessions", { token })).body.sessions.find((session: { current: boolean }) => session.current);
			expect(current.client).toBe(client);
		}
	});

	test("lets an app session follow its device to another network only when it asked at sign in", async () => {
		await api.register();
		const { token, body } = await api.signInBound("testuser", clientHash, { ipBound: false });
		expect(body.ipBound).toBe(false);

		// Until the client says it is an app, the session stays on its IP.
		api.expectFailure(await api.request("GET", "/account", { token, ip: "203.0.113.99" }), 401, "UNAUTHORIZED");
		expect((await api.request("PATCH", "/sessions/current", { token, body: { client: "android", version: "10.7.0" } })).status).toBe(204);
		expect((await api.request("GET", "/account", { token, ip: "203.0.113.99" })).status).toBe(200);
		expect((await api.request("GET", "/sessions", { token })).body.sessions[0].ipBound).toBe(false);

		api.expectFailure(await api.request("PATCH", "/sessions/current", { token, body: { ipBound: false } }), 422, "VALIDATION_FAILED");
		expect((await api.request("PATCH", "/sessions/current", { token, ip: "203.0.113.99", body: { ipBound: true } })).status).toBe(204);
		expect((await api.request("GET", "/sessions", { token, ip: "203.0.113.99" })).body.sessions[0].ipBound).toBe(true);
		api.expectFailure(await api.request("GET", "/account", { token }), 401, "UNAUTHORIZED");
		expect((await api.request("GET", "/account", { token, ip: "203.0.113.99" })).status).toBe(200);
	});

	test("lists and revokes sessions without exposing IP addresses or tokens", async () => {
		const first = await api.signedInAccount();
		const second = await api.signIn();
		expect((await api.request("PATCH", "/sessions/current", { token: second, body: { client: "android", version: "10.2.0" } })).status).toBe(204);
		const listed = (await api.request("GET", "/sessions", { token: first })).body.sessions;
		expect(listed).toHaveLength(2);
		expect(listed.some((session: { client: string; version: string }) => session.client === "android" && session.version === "10.2.0")).toBe(true);
		expect(JSON.stringify(listed)).not.toContain("198.51.100.7");
		expect(JSON.stringify(listed)).not.toContain(second);
		const other = listed.find((session: { current: boolean }) => !session.current);
		expect((await api.request("DELETE", `/sessions/${other.id}`, { token: first })).status).toBe(204);
		api.expectFailure(await api.request("GET", "/account", { token: second }), 401, "UNAUTHORIZED");
		expect((await api.request("GET", "/account", { token: first })).status).toBe(200);
	});

	test("keeps other sessions when one signs out", async () => {
		const first = await api.signedInAccount();
		const second = await api.signIn();

		await api.request("DELETE", "/sessions/current", { token: first });

		expect((await api.request("GET", "/account", { token: second })).status).toBe(200);
	});

	test("signs out every session and legacy token", async () => {
		const first = await api.signedInAccount();
		const second = await api.signIn();
		const legacy = await fixture.getToken();

		expect((await api.request("DELETE", "/sessions", { token: first })).status).toBe(204);

		api.expectFailure(await api.request("GET", "/account", { token: first }), 401, "UNAUTHORIZED");
		api.expectFailure(await api.request("GET", "/account", { token: second }), 401, "UNAUTHORIZED");
		await expectError(fixture.apiRequest("getPasswords", { username: "testuser", password: legacy }), 25);
	});

	test("tells a revoked session why it ended, but not one that signed out or changed IP", async () => {
		const first = await api.signedInAccount();
		const second = await api.signIn();
		const reason = async (token: string, ip?: string) => (await api.request("GET", "/account", { token, ...(ip ? { ip } : {}) })).body.error.details?.reason;

		expect(await reason(first, "203.0.113.99")).toBeUndefined();
		const other = (await api.request("GET", "/sessions", { token: first })).body.sessions.find((session: { current: boolean }) => !session.current);
		await api.request("DELETE", `/sessions/${other.id}`, { token: first });
		expect(await reason(second)).toBe("REVOKED");

		await api.request("DELETE", "/sessions/current", { token: first });
		expect(await reason(first)).toBeUndefined();

		const third = await api.signIn();
		const fourth = await api.signIn();
		await api.request("DELETE", "/sessions", { token: third });
		expect(await reason(third)).toBe("REVOKED");
		expect(await reason(fourth)).toBe("REVOKED");
		api.expectFailure(await api.request("GET", "/account", { token: fourth }), 401, "UNAUTHORIZED");
	});

	test("does not let one account use another account's session", async () => {
		const first = await api.signedInAccount("firstuser");
		await api.signedInAccount("seconduser");

		const created = await api.request("POST", "/passwords", { token: first, body: entry() });
		const second = await api.signIn("seconduser");

		api.expectFailure(await api.request("GET", `/passwords/${created.body.id}`, { token: second }), 404, "NOT_FOUND");
		expect((await api.request("GET", "/passwords", { token: second })).body).toEqual({ passwords: [], index: null });
	});

	test("rehashes passwords stored with old parameters", async () => {
		await api.register();
		const weak = await Bun.password.hash(clientHash, { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 });
		await fixture.database.updateUserPassword("testuser", weak);

		await api.signIn();

		expect((await fixture.database.findUser("testuser"))?.password).not.toBe(weak);
	});
});

describe("device-bound sessions", () => {
	async function bound() {
		await api.register();
		return api.signInBound();
	}

	test("agree on a MAC key with X448 and ML-KEM-1024 at sign in", async () => {
		const { token, device, body } = await bound();
		expect(body.deviceBound).toBe(true);
		expect(body.deviceCiphertext).toHaveLength(DEVICE_KEY_CHARACTERS);
		expect(Math.abs(body.serverTime - Date.now())).toBeLessThan(5_000);
		expect(device.macKey).toHaveLength(64);
		expect(JSON.stringify(body)).not.toContain(toBase64Url(device.macKey!));

		expect((await api.request("GET", "/account", { token })).status).toBe(200);
		const listed = (await api.request("GET", "/sessions", { token })).body.sessions;
		expect(listed[0].deviceBound).toBe(true);
	});

	test("refuse the token without a proof", async () => {
		const { token } = await bound();
		const error = api.expectFailure(await api.request("GET", "/account", { token, unsigned: true }), 401, "UNAUTHORIZED");
		expect(error.details.reason).toBe("PROOF_REQUIRED");
		expect(typeof error.details.serverTime).toBe("number");
	});

	test("refuse a proof that is replayed, made with another key or for another request", async () => {
		const { token, device } = await bound();
		const other = { ...(await testDevice()), macKey: crypto.getRandomValues(new Uint8Array(64)) };
		const reason = async (proof: string, path = "/account", body?: unknown) =>
			(
				await api.request(body === undefined ? "GET" : "POST", path, {
					token,
					unsigned: true,
					headers: { "passky-proof": proof },
					...(body === undefined ? {} : { body }),
				})
			).body.error?.details?.reason;

		const proof = await proofFor(device, token, "GET", "account", "");
		expect(await reason(proof)).toBeUndefined();
		expect(await reason(proof)).toBe("PROOF_INVALID");

		expect(await reason(await proofFor(other, token, "GET", "account", ""))).toBe("PROOF_INVALID");
		expect(await reason(await proofFor(device, token, "GET", "sessions", ""))).toBe("PROOF_INVALID");
		expect(await reason(await proofFor(device, "x".repeat(43), "GET", "account", ""))).toBe("PROOF_INVALID");
		expect(
			await reason(await proofFor(device, token, "POST", "passwords", JSON.stringify(entry())), "/passwords", entry({ website: otherEncryptedValue })),
		).toBe("PROOF_INVALID");
		expect(await reason((await proofFor(device, token, "GET", "account", "")).replace(/^v1/, "v2"))).toBe("PROOF_INVALID");
		expect(await reason("v1.1.2.3")).toBe("PROOF_INVALID");
	});

	test("tell a client with a wrong clock the server time", async () => {
		const { token } = await bound();
		const error = api.expectFailure(await api.request("GET", "/account", { token, signedAt: Date.now() - 10 * 60_000 }), 401, "UNAUTHORIZED");
		expect(error.details.reason).toBe("PROOF_EXPIRED");
		expect((await api.request("GET", "/account", { token, signedAt: Date.now() - 2 * 60_000 })).status).toBe(200);
	});

	test("refuse a device key that is not an X448 and ML-KEM-1024 public key", async () => {
		await api.register();
		// All zero bytes make a low-order X448 key, whose shared secret is zero.
		for (const deviceKey of ["short", "A".repeat(DEVICE_KEY_CHARACTERS), "!".repeat(DEVICE_KEY_CHARACTERS), 5]) {
			api.expectFailure(await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, deviceKey } }), 422, "VALIDATION_FAILED");
		}
	});

	test("keep the MAC key encrypted at rest and only for the server secret that sealed it", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		const cache = new Cache();
		let now = Date.now();
		const store = new SessionStore(cache, () => now, "a".repeat(64));
		try {
			const macKey = crypto.getRandomValues(new Uint8Array(64));
			const { token } = await store.create("testuser", "203.0.113.1", macKey);
			const hash = new Bun.CryptoHasher("sha256").update(token).digest("hex");
			const stored = async () => JSON.parse((await cache.sharedGet(`session-token:${hash}`))!);
			const record = await stored();
			expect(typeof record.deviceMac).toBe("string");
			expect(JSON.stringify(record)).not.toContain(toBase64Url(macKey));

			const refuse = async () => {
				throw new Error("no proof");
			};
			now += 20 * 60_000;
			await expect(store.verify(token, "203.0.113.1", refuse)).rejects.toThrow("no proof");
			expect(await store.verify(token, "203.0.113.1")).toBeNull();
			expect((await stored()).lastSeen).toBe(record.lastSeen);

			let proven: Uint8Array | null = null;
			const verified = await store.verify(token, "203.0.113.1", async (key) => {
				proven = key;
			});
			expect(proven!).toEqual(macKey);
			expect(verified?.deviceBound).toBe(true);
			expect((await stored()).lastSeen).toBe(now);

			const otherSecret = new SessionStore(cache, () => now, "b".repeat(64));
			expect(await otherSecret.verify(token, "203.0.113.1", async () => undefined)).toBeNull();
		} finally {
			cache.close();
		}
	});
});

describe("session lifetime", () => {
	test("caps REST and legacy sessions together and removes evicted tokens", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { TokenStore } = await import("../src/tokens.ts");
		const { Cache, MAX_ACCOUNT_SESSIONS } = await import("../src/cache.ts");
		const cache = new Cache();
		const rest = new SessionStore(cache);
		const legacy = new TokenStore(cache);
		try {
			const oldest = await rest.create("testuser", "203.0.113.1");
			for (let index = 0; index < MAX_ACCOUNT_SESSIONS - 1; index++) await rest.create("testuser", "203.0.113.1");
			const one = await legacy.issue("testuser", "192.0.2.1");
			const two = await legacy.issue("testuser", "192.0.2.2");
			expect(await rest.verify(oldest.token, "203.0.113.1")).toBeNull();
			expect(await legacy.verify("testuser", "192.0.2.1", one)).toBe(true);
			expect(await legacy.verify("testuser", "192.0.2.2", two)).toBe(true);
			expect(await cache.accountSessions("testuser")).toHaveLength(MAX_ACCOUNT_SESSIONS);
			expect(await cache.sharedKeys("session-token:")).toHaveLength(MAX_ACCOUNT_SESSIONS - 2);
		} finally {
			cache.close();
		}
	});

	test("keeps the cap under concurrent session creation", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache, MAX_ACCOUNT_SESSIONS } = await import("../src/cache.ts");
		const cache = new Cache();
		const store = new SessionStore(cache);
		try {
			await Promise.all(Array.from({ length: MAX_ACCOUNT_SESSIONS * 2 }, () => store.create("testuser", "203.0.113.1")));
			expect(await store.list("testuser")).toHaveLength(MAX_ACCOUNT_SESSIONS);
			expect(await cache.sharedKeys("session-token:")).toHaveLength(MAX_ACCOUNT_SESSIONS);
		} finally {
			cache.close();
		}
	});

	test("stores only a per-session IP fingerprint and shares the secret across instances", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		const cache = new Cache();
		const secret = "shared-test-secret-0123456789abcdef";
		const first = new SessionStore(cache, Date.now, secret);
		const second = new SessionStore(cache, Date.now, secret);
		try {
			const one = await first.create("testuser", "203.0.113.10");
			const two = await first.create("testuser", "203.0.113.10");
			const records = await Promise.all((await cache.accountSessions("testuser")).map((member) => cache.sharedGet(member.primary)));
			expect(records).toHaveLength(2);
			expect(records.every((record) => !record!.includes("203.0.113.10"))).toBe(true);
			expect(JSON.parse(records[0]!).ipTag).not.toBe(JSON.parse(records[1]!).ipTag);
			// HMAC-SHA-512, hex.
			expect(JSON.parse(records[0]!).ipTag).toMatch(/^[0-9a-f]{128}$/);
			expect(await second.verify(one.token, "203.0.113.10")).not.toBeNull();
			expect(await second.verify(two.token, "203.0.113.11")).toBeNull();
		} finally {
			cache.close();
		}
	});

	test("ends a web session after four idle hours and after a day at most", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		let now = Date.parse("2026-01-01T00:00:00Z");
		const cache = new Cache();
		const store = new SessionStore(cache, () => now);

		try {
			const { token } = await store.create("testuser");
			for (let step = 0; step < 6; step++) {
				now += 3 * 60 * 60 * 1000 + 59 * 60 * 1000;
				expect(await store.verify(token)).not.toBeNull();
			}
			now += 2 * 60 * 60 * 1000;
			expect(await store.verify(token)).toBeNull();

			const idle = await store.create("testuser");
			now += 4 * 60 * 60 * 1000 + 1000;
			expect(await store.verify(idle.token)).toBeNull();
		} finally {
			cache.close();
		}
	});

	test("keeps an app session bound to its device for two idle weeks and a month at most", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		let now = Date.parse("2026-01-01T00:00:00Z");
		const cache = new Cache();
		const store = new SessionStore(cache, () => now);
		const prove = async () => undefined;
		const day = 24 * 60 * 60 * 1000;

		try {
			const { token } = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(token, "203.0.113.1", prove))!, "android", "10.7.0");
			for (let step = 0; step < 2; step++) {
				now += 13 * day;
				expect(await store.verify(token, "203.0.113.1", prove)).not.toBeNull();
			}
			const [listed] = await store.list("testuser");
			expect(listed!.client).toBe("android");
			now += 4 * day + 1000;
			expect(await store.verify(token, "203.0.113.1", prove)).toBeNull();

			const idle = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(idle.token, "203.0.113.1", prove))!, "ios", "10.7.0");
			now += 14 * day + 1000;
			expect(await store.verify(idle.token, "203.0.113.1", prove)).toBeNull();

			const safari = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(safari.token, "203.0.113.1", prove))!, "safari-extension", "10.7.0");
			now += 10 * day;
			expect((await store.verify(safari.token, "203.0.113.1", prove))?.client).toBe("safari-extension");
		} finally {
			cache.close();
		}
	});

	test("keeps the short limits for the web app and for sessions without a device key", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		let now = Date.parse("2026-01-01T00:00:00Z");
		const cache = new Cache();
		const store = new SessionStore(cache, () => now);
		const prove = async () => undefined;

		try {
			const web = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(web.token, "203.0.113.1", prove))!, "web", "10.7.0");
			const unbound = await store.create("testuser", "203.0.113.1");
			await store.updateClient((await store.verify(unbound.token, "203.0.113.1"))!, "android", "10.7.0");
			const silent = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));

			now += 4 * 60 * 60 * 1000 + 1000;
			expect(await store.verify(web.token, "203.0.113.1", prove)).toBeNull();
			expect(await store.verify(unbound.token, "203.0.113.1")).toBeNull();
			expect(await store.verify(silent.token, "203.0.113.1", prove)).toBeNull();
		} finally {
			cache.close();
		}
	});

	test("lets a session say what it is only once, so a web session can not pass for an app", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		let now = Date.parse("2026-01-01T00:00:00Z");
		const cache = new Cache();
		const store = new SessionStore(cache, () => now);
		const prove = async () => undefined;

		try {
			const { token } = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(token, "203.0.113.1", prove))!, "web", "10.6.0");
			await store.updateClient((await store.verify(token, "203.0.113.1", prove))!, "android", "10.7.0");
			const [listed] = await store.list("testuser");
			expect(listed).toMatchObject({ client: "web", version: "10.7.0" });

			now += 4 * 60 * 60 * 1000 + 1000;
			expect(await store.verify(token, "203.0.113.1", prove)).toBeNull();
		} finally {
			cache.close();
		}
	});

	test("still binds an app session to the IP it signed in from", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		const cache = new Cache();
		const store = new SessionStore(cache);
		const prove = async () => undefined;

		try {
			const { token } = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)));
			await store.updateClient((await store.verify(token, "203.0.113.1", prove))!, "android", "10.7.0");
			expect(await store.verify(token, "198.51.100.7", prove)).toBeNull();
			expect(await store.verify(token, "203.0.113.1", prove)).not.toBeNull();
		} finally {
			cache.close();
		}
	});

	test("keeps the short limits of sessions from before IP binding", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		const cache = new Cache();
		let now = Date.now();
		const store = new SessionStore(cache, () => now);
		const token = "a".repeat(43);
		const hash = new Bun.CryptoHasher("sha256").update(token).digest("hex");

		try {
			await cache.sharedSet(`session-token:${hash}`, "testuser", 24 * 60 * 60);
			await cache.sharedSet(`session:testuser:${hash}`, String(now), 24 * 60 * 60);
			expect(await store.verify(token, "198.51.100.7")).not.toBeNull();
			now += 12 * 60 * 60 * 1000;
			expect(await store.verify(token, "198.51.100.7")).toBeNull();
		} finally {
			cache.close();
		}
	});

	test("keeps the IP binding for the web app and for sessions without a device key", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache } = await import("../src/cache.ts");
		const cache = new Cache();
		const store = new SessionStore(cache);
		const prove = async () => undefined;

		try {
			const web = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)), true);
			await store.updateClient((await store.verify(web.token, "203.0.113.1", prove))!, "web", "10.7.0");
			const unbound = await store.create("testuser", "203.0.113.1", undefined, true);
			await store.updateClient((await store.verify(unbound.token, "203.0.113.1"))!, "android", "10.7.0");
			const app = await store.create("testuser", "203.0.113.1", crypto.getRandomValues(new Uint8Array(64)), true);
			await store.updateClient((await store.verify(app.token, "203.0.113.1", prove))!, "ios", "10.7.0");

			expect(await store.verify(web.token, "198.51.100.7", prove)).toBeNull();
			expect(await store.verify(unbound.token, "198.51.100.7")).toBeNull();
			expect(await store.verify(app.token, "198.51.100.7", prove)).not.toBeNull();
			const listed = await store.list("testuser");
			expect(listed.map((session) => session.ipBound).sort()).toEqual([false, true, true]);
		} finally {
			cache.close();
		}
	});

	test("keeps the list of an account's sessions as long as its longest session", async () => {
		const { MAX_SESSION_LIFETIME_SECONDS } = await import("../src/api/session-store.ts");
		const { ACCOUNT_SESSION_INDEX_TTL } = await import("../src/cache.ts");
		expect(ACCOUNT_SESSION_INDEX_TTL).toBeGreaterThanOrEqual(MAX_SESSION_LIFETIME_SECONDS);
	});

	test("keeps the list of an account's sessions while a session in it is used", async () => {
		const { SessionStore } = await import("../src/api/session-store.ts");
		const { Cache, ACCOUNT_SESSION_INDEX_TTL } = await import("../src/cache.ts");
		const cache = new Cache();
		const store = new SessionStore(cache);
		try {
			const { token } = await store.create("testuser", "203.0.113.1");
			// A list written by an older server lasted only 12 hours.
			const index = (cache as unknown as { memory: Map<string, { expiresAt: number }> }).memory.get("account-sessions:testuser")!;
			index.expiresAt = Date.now() + 12 * 60 * 60 * 1000;
			expect(await store.verify(token, "203.0.113.1")).not.toBeNull();
			expect(index.expiresAt).toBeGreaterThan(Date.now() + (ACCOUNT_SESSION_INDEX_TTL - 60) * 1000);
			expect(await store.list("testuser")).toHaveLength(1);
		} finally {
			cache.close();
		}
	});
});

describe("account", () => {
	test("deletes the account after confirming the master password", async () => {
		const token = await api.signedInAccount();
		await api.request("POST", "/passwords", { token, body: entry() });

		api.expectFailure(await api.request("DELETE", "/account", { token }), 415, "UNSUPPORTED_MEDIA_TYPE");
		api.expectFailure(await api.request("DELETE", "/account", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect(await fixture.database.findUser("testuser")).not.toBeNull();

		expect((await api.request("DELETE", "/account", { token, body: { password: clientHash } })).status).toBe(204);
		expect(await fixture.database.findUser("testuser")).toBeNull();
		expect(await fixture.database.userPasswordCount("testuser")).toBe(0);
		api.expectFailure(await api.request("GET", "/account", { token }), 401, "UNAUTHORIZED");
	});

	test("changes the master password, re-encrypts every password and signs out everywhere", async () => {
		const token = await api.signedInAccount();
		const other = await api.signIn();
		const first = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		const second = (await api.request("POST", "/passwords", { token, body: entry({ folder: encryptedValue }) })).body.id;
		const newKdf = "$argon2id$v=19$m=131072,t=4,p=4$b3RoZXJzYWx0b3RoZXJzYQ";
		const reencrypted = [first, second].map((id) => ({
			id,
			...entry({ website: otherEncryptedValue, folder: otherEncryptedValue, favorite: otherEncryptedValue, otp: otherEncryptedValue }),
		}));

		const response = await api.request("PUT", "/account/master-password", {
			token,
			body: { password: clientHash, newPassword: otherClientHash, kdf: newKdf, passwords: reencrypted },
		});

		expect(response.status).toBe(200);
		expect(response.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		api.expectFailure(await api.request("GET", "/account", { token }), 401, "UNAUTHORIZED");
		api.expectFailure(await api.request("GET", "/account", { token: other }), 401, "UNAUTHORIZED");

		const stored = await api.request("GET", "/passwords", { token: response.body.token });
		expect(stored.body.passwords.map((row: { website: string; otp: string }) => [row.website, row.otp])).toEqual([
			[otherEncryptedValue, otherEncryptedValue],
			[otherEncryptedValue, otherEncryptedValue],
		]);

		expect((await api.request("GET", "/accounts/testuser/kdf")).body.kdf).toBe(newKdf);
		api.expectFailure(await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash } }), 401, "INVALID_CREDENTIALS");
		await api.signIn("testuser", otherClientHash);
	});

	test("refuses a master password change when the vault changed meanwhile", async () => {
		const token = await api.signedInAccount();
		const first = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		await api.request("POST", "/passwords", { token, body: entry() });

		const response = await api.request("PUT", "/account/master-password", {
			token,
			body: { password: clientHash, newPassword: otherClientHash, kdf, passwords: [{ id: first, ...entry() }] },
		});

		api.expectFailure(response, 409, "VAULT_CHANGED");
		await api.signIn("testuser", clientHash);
	});

	test("validates master password changes before touching anything", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		const valid = { password: clientHash, newPassword: otherClientHash, kdf, passwords: [{ id, ...entry() }] };

		api.expectFailure(await api.request("PUT", "/account/master-password", { token, body: { ...valid, password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect(
			api.expectFailure(await api.request("PUT", "/account/master-password", { token, body: { ...valid, newPassword: "x" } }), 422, "VALIDATION_FAILED")
				.details,
		).toEqual({ field: "newPassword" });
		expect(
			api.expectFailure(await api.request("PUT", "/account/master-password", { token, body: { ...valid, kdf: "x" } }), 422, "VALIDATION_FAILED").details,
		).toEqual({ field: "kdf" });
		expect(
			api.expectFailure(
				await api.request("PUT", "/account/master-password", { token, body: { ...valid, passwords: [{ id: 0, ...entry() }] } }),
				422,
				"VALIDATION_FAILED",
			).details,
		).toEqual({ field: "passwords[0].id" });
		expect(
			api.expectFailure(
				await api.request("PUT", "/account/master-password", { token, body: { ...valid, passwords: [{ id, ...entry({ message: "short" }) }] } }),
				422,
				"VALIDATION_FAILED",
			).details,
		).toEqual({
			field: "passwords[0].message",
		});

		expect((await api.request("GET", "/account", { token })).status).toBe(200);
		await api.signIn("testuser", clientHash);
	});

	test("redeems a license once", async () => {
		const token = await api.signedInAccount();
		const license = "AAAAA-BBBBB-CCCCC-DDDDD-EEEEE";
		await fixture.database.createLicenses([license], 30);

		api.expectFailure(await api.request("POST", "/account/license", { token, body: { license: "short" } }), 422, "VALIDATION_FAILED");
		api.expectFailure(await api.request("POST", "/account/license", { token, body: { license: "ZZZZZ-BBBBB-CCCCC-DDDDD-EEEEE" } }), 422, "LICENSE_INVALID");

		const redeemed = await api.request("POST", "/account/license", { token, body: { license } });
		expect(redeemed.status).toBe(200);
		expect(redeemed.body.premiumExpires).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(redeemed.body.passwords.max).toBe(config.account.premiumMaxPasswords < 0 ? null : config.account.premiumMaxPasswords);

		const other = await api.signedInAccount("otheruser");
		api.expectFailure(await api.request("POST", "/account/license", { token: other, body: { license } }), 409, "LICENSE_USED");
	});
});

describe("passwords", () => {
	test("creates, reads, replaces and deletes passwords", async () => {
		const token = await api.signedInAccount();

		const created = await api.request("POST", "/passwords", { token, body: entry({ folder: encryptedValue }) });
		expect(created.status).toBe(201);
		expect(created.headers.get("location")).toBe(`/api/v1/passwords/${created.body.id}`);
		expect(created.body).toEqual({ id: expect.any(Number), ...entry({ folder: encryptedValue, favorite: "", otp: "", kind: "", data: "" }) });

		const read = (await api.request("GET", `/passwords/${created.body.id}`, { token })).body;
		expect(read).toEqual({ ...created.body, createdAt: expect.any(String), updatedAt: read.createdAt, passwordChangedAt: read.createdAt });

		const replaced = await api.request("PUT", `/passwords/${created.body.id}`, { token, body: entry({ website: otherEncryptedValue }) });
		expect(replaced.status).toBe(200);
		expect(replaced.body).toEqual({ id: created.body.id, ...entry({ website: otherEncryptedValue, folder: "", favorite: "", otp: "", kind: "", data: "" }) });
		const reread = (await api.request("GET", `/passwords/${created.body.id}`, { token })).body;
		expect(reread).toMatchObject(replaced.body);
		expect(reread.createdAt).toBe(read.createdAt);

		expect((await api.request("DELETE", `/passwords/${created.body.id}`, { token })).status).toBe(204);
		api.expectFailure(await api.request("GET", `/passwords/${created.body.id}`, { token }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("DELETE", `/passwords/${created.body.id}`, { token }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("PUT", `/passwords/${created.body.id}`, { token, body: entry() }), 404, "NOT_FOUND");
	});

	test("keeps created, updated and password changed times", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		const read = async () =>
			(await api.request("GET", `/passwords/${id}`, { token })).body as { createdAt: string; updatedAt: string; passwordChangedAt: string };
		const created = await read();
		expect(Date.parse(created.createdAt)).toBeGreaterThan(Date.now() - 60_000);

		await Bun.sleep(5);
		await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id, folder: otherEncryptedValue, favorite: otherEncryptedValue }] } });
		const moved = await read();
		expect(moved.createdAt).toBe(created.createdAt);
		expect(Date.parse(moved.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));
		expect(moved.passwordChangedAt).toBe(created.passwordChangedAt);

		await Bun.sleep(5);
		await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id, password: otherEncryptedValue }] } });
		const changed = await read();
		expect(Date.parse(changed.passwordChangedAt)).toBeGreaterThan(Date.parse(moved.passwordChangedAt));
		expect(changed.updatedAt).toBe(changed.passwordChangedAt);

		await Bun.sleep(5);
		await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id, data: otherEncryptedValue }] } });
		expect(Date.parse((await read()).passwordChangedAt)).toBeGreaterThan(Date.parse(changed.passwordChangedAt));

		await Bun.sleep(5);
		const before = await read();
		await api.request("PUT", `/passwords/${id}`, { token, body: entry({ website: otherEncryptedValue }) });
		const replaced = await read();
		expect(replaced.createdAt).toBe(created.createdAt);
		expect(Date.parse(replaced.passwordChangedAt)).toBeGreaterThan(Date.parse(before.passwordChangedAt));
	});

	test("keeps the times through a master password change", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		const before = (await api.request("GET", `/passwords/${id}`, { token })).body;

		await Bun.sleep(5);
		const response = await api.request("PUT", "/account/master-password", {
			token,
			body: { password: clientHash, newPassword: otherClientHash, kdf, passwords: [{ id, ...entry({ website: otherEncryptedValue }) }] },
		});
		expect(response.status).toBe(200);

		const after = (await api.request("GET", `/passwords/${id}`, { token: response.body.token })).body;
		expect({ createdAt: after.createdAt, updatedAt: after.updatedAt, passwordChangedAt: after.passwordChangedAt }).toEqual({
			createdAt: before.createdAt,
			updatedAt: before.updatedAt,
			passwordChangedAt: before.passwordChangedAt,
		});
	});

	test("imports the original dates of other password managers", async () => {
		const token = await api.signedInAccount();
		const imported = await api.request("POST", "/passwords/import", {
			token,
			body: {
				passwords: [
					{ ...entry(), createdAt: "2019-03-01T10:00:00Z", updatedAt: "2021-05-01T10:00:00Z", passwordChangedAt: "2020-01-01T10:00:00Z" },
					{ ...entry(), updatedAt: "2022-02-02T00:00:00.000Z" },
					entry(),
				],
			},
		});
		expect(imported.status).toBe(201);

		const [dated, partial, fresh] = (await api.request("GET", "/passwords", { token })).body.passwords;
		expect(dated).toMatchObject({
			createdAt: "2019-03-01T10:00:00.000Z",
			updatedAt: "2021-05-01T10:00:00.000Z",
			passwordChangedAt: "2020-01-01T10:00:00.000Z",
		});
		expect(partial).toMatchObject({
			createdAt: "2022-02-02T00:00:00.000Z",
			updatedAt: "2022-02-02T00:00:00.000Z",
			passwordChangedAt: "2022-02-02T00:00:00.000Z",
		});
		expect(Date.parse(fresh.createdAt)).toBeGreaterThan(Date.now() - 60_000);

		for (const createdAt of [new Date(Date.now() + 2 * 86_400_000).toISOString(), "1999-12-31T23:59:59Z", "yesterday", "2020-01-01"]) {
			const refused = api.expectFailure(
				await api.request("POST", "/passwords/import", { token, body: { passwords: [{ ...entry(), createdAt }] } }),
				422,
				"VALIDATION_FAILED",
			);
			expect(refused.details).toEqual({ field: "passwords[0].createdAt" });
		}
	});

	test("treats malformed ids as missing passwords", async () => {
		const token = await api.signedInAccount();

		for (const id of ["abc", "-1", "1.5", "9".repeat(16), "1e3"]) {
			api.expectFailure(await api.request("GET", `/passwords/${id}`, { token }), 404, "NOT_FOUND");
		}
	});

	test("validates every encrypted field", async () => {
		const token = await api.signedInAccount();
		const limits = { website: 255, username: 255, password: 255, message: 10_000, folder: 255, favorite: 255, otp: 1_024 };

		for (const [field, maximum] of Object.entries(limits)) {
			for (const value of ["x".repeat(35), "x".repeat(maximum + 1), `${"x".repeat(40)} space`, 42]) {
				const error = api.expectFailure(await api.request("POST", "/passwords", { token, body: { ...entry(), [field]: value } }), 422, "VALIDATION_FAILED");
				expect(error.details).toEqual({ field });
			}

			expect((await api.request("POST", "/passwords", { token, body: { ...entry(), [field]: "x".repeat(maximum) } })).status).toBe(201);
		}

		for (const field of ["website", "username", "password", "message"]) {
			const { [field]: _removed, ...rest } = entry();
			expect(api.expectFailure(await api.request("POST", "/passwords", { token, body: rest }), 422, "VALIDATION_FAILED").details).toEqual({ field });
			expect(
				api.expectFailure(await api.request("POST", "/passwords", { token, body: { ...entry(), [field]: "" } }), 422, "VALIDATION_FAILED").details,
			).toEqual({ field });
		}

		expect((await api.request("POST", "/passwords", { token, body: { ...entry(), folder: "", favorite: "", otp: "" } })).status).toBe(201);
	});

	test("enforces the password limit of the account", async () => {
		const token = await api.signedInAccount();
		await fixture.database.adminUpdateAccount("testuser", null, 2, false, false);

		await api.request("POST", "/passwords", { token, body: entry() });
		await api.request("POST", "/passwords", { token, body: entry() });

		const error = api.expectFailure(await api.request("POST", "/passwords", { token, body: entry() }), 403, "PASSWORD_LIMIT_REACHED");
		expect(error.details).toEqual({ max: 2 });
		api.expectFailure(await api.request("POST", "/passwords/import", { token, body: { passwords: [entry()] } }), 403, "PASSWORD_LIMIT_REACHED");
	});

	test("changes several passwords atomically", async () => {
		const token = await api.signedInAccount();
		const first = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		const second = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;

		const moved = await api.request("PATCH", "/passwords", {
			token,
			body: {
				passwords: [
					{ id: first, folder: otherEncryptedValue },
					{ id: second, folder: otherEncryptedValue, favorite: otherEncryptedValue },
				],
			},
		});
		expect(moved.status).toBe(204);

		const after = (await api.request("GET", "/passwords", { token })).body.passwords;
		expect(after).toMatchObject([
			{ id: first, ...entry({ folder: otherEncryptedValue, favorite: "", otp: "", kind: "", data: "" }) },
			{ id: second, ...entry({ folder: otherEncryptedValue, favorite: otherEncryptedValue, otp: "", kind: "", data: "" }) },
		]);

		const other = await api.signedInAccount("otheruser");
		const foreign = (await api.request("POST", "/passwords", { token: other, body: entry() })).body.id;

		api.expectFailure(
			await api.request("PATCH", "/passwords", {
				token,
				body: {
					passwords: [
						{ id: first, folder: "" },
						{ id: foreign, folder: "" },
					],
				},
			}),
			409,
			"VAULT_CHANGED",
		);

		expect((await api.request("GET", "/passwords", { token })).body.passwords).toEqual(after);
		expect((await fixture.database.getPassword("otheruser", foreign))?.folder).toBe("");
	});

	test("validates batch changes", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;

		expect(api.expectFailure(await api.request("PATCH", "/passwords", { token, body: {} }), 422, "VALIDATION_FAILED").details).toEqual({ field: "passwords" });
		expect(api.expectFailure(await api.request("PATCH", "/passwords", { token, body: { passwords: ["x"] } }), 422, "VALIDATION_FAILED").details).toEqual({
			field: "passwords[0]",
		});
		expect(api.expectFailure(await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id }] } }), 422, "VALIDATION_FAILED").details).toEqual({
			field: "passwords[0]",
		});
		expect(
			api.expectFailure(await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id: "1", folder: "" }] } }), 422, "VALIDATION_FAILED").details,
		).toEqual({ field: "passwords[0].id" });
		expect(
			api.expectFailure(await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id, website: "" }] } }), 422, "VALIDATION_FAILED").details,
		).toEqual({ field: "passwords[0].website" });
	});

	test("imports every password or none", async () => {
		const token = await api.signedInAccount();

		const failed = api.expectFailure(
			await api.request("POST", "/passwords/import", { token, body: { passwords: [entry(), entry(), entry({ password: "bad" })] } }),
			422,
			"VALIDATION_FAILED",
		);
		expect(failed.details).toEqual({ field: "passwords[2].password" });
		expect(await fixture.database.userPasswordCount("testuser")).toBe(0);

		const imported = await api.request("POST", "/passwords/import", { token, body: { passwords: [entry(), entry({ otp: otherEncryptedValue }), entry()] } });
		expect(imported.status).toBe(201);
		expect(imported.body).toEqual({ imported: 3 });
		expect(await fixture.database.userPasswordCount("testuser")).toBe(3);

		expect((await api.request("POST", "/passwords/import", { token, body: { passwords: [] } })).body).toEqual({ imported: 0 });
	});

	test("deletes every password after confirming the master password", async () => {
		const token = await api.signedInAccount();
		await api.request("POST", "/passwords/import", { token, body: { passwords: [entry(), entry()] } });

		api.expectFailure(await api.request("DELETE", "/passwords", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect(await fixture.database.userPasswordCount("testuser")).toBe(2);

		expect((await api.request("DELETE", "/passwords", { token, body: { password: clientHash } })).status).toBe(204);
		expect(await fixture.database.userPasswordCount("testuser")).toBe(0);
	});
});

describe("legacy compatibility", () => {
	test("shares accounts and passwords with the legacy API", async () => {
		const token = await api.signedInAccount();
		const created = (await api.request("POST", "/passwords", { token, body: entry({ folder: encryptedValue }) })).body;

		const legacy = await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 0);
		expect(legacy.passwords).toEqual([created]);

		await fixture.createAccount("legacyuser");
		const legacySession = await api.signIn("legacyuser");
		expect((await api.request("GET", "/account", { token: legacySession })).body.kdf).toBeNull();
	});
});

describe("rate limits", () => {
	test("limit sign in attempts per address and per username", async () => {
		const limited = await createFixture({ limiterEnabled: false }, { api: { limiterEnabled: true } });
		const client = v1Client(limited);

		try {
			await client.register();

			for (let attempt = 0; attempt < 10; attempt++) {
				expect((await client.request("POST", "/sessions", { body: { username: "testuser", password: otherClientHash } })).status).toBe(401);
			}

			const blocked = await client.request("POST", "/sessions", { body: { username: "testuser", password: clientHash } });
			const error = client.expectFailure(blocked, 429, "RATE_LIMITED");
			expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
			expect(error.details.retryAfter).toBe(Number(blocked.headers.get("retry-after")));

			client.expectFailure(
				await client.request("POST", "/sessions", { ip: "203.0.113.5", body: { username: "testuser", password: clientHash } }),
				429,
				"RATE_LIMITED",
			);
			expect((await client.request("POST", "/sessions", { ip: "203.0.113.5", body: { username: "otheruser", password: clientHash } })).status).toBe(401);
		} finally {
			await limited.close();
		}
	});

	test("limit master password confirmations per account", async () => {
		const limited = await createFixture({ limiterEnabled: false }, { api: { limiterEnabled: true } });
		const client = v1Client(limited);

		try {
			const token = await client.signedInAccount();

			for (let attempt = 0; attempt < 10; attempt++) {
				client.expectFailure(await client.request("DELETE", "/account", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
			}

			client.expectFailure(await client.request("DELETE", "/account", { token, body: { password: clientHash } }), 429, "RATE_LIMITED");
			expect(await limited.database.findUser("testuser")).not.toBeNull();
		} finally {
			await limited.close();
		}
	});
});

describe("metrics", () => {
	test("label API requests by route, not by id", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		await api.request("GET", `/passwords/${id}`, { token });

		const metrics = await (await fixture.app.handle(new Request("http://passky.test/metrics"))).text();

		expect(metrics).toContain('route="/api/v1/passwords/:id"');
		expect(metrics).toContain('route="/api/v1/sessions"');
		expect(metrics).not.toContain(`/api/v1/passwords/${id}"`);
	});
});

describe("items that are not logins", () => {
	const kind = "k".repeat(40);
	const data = "d".repeat(60_000);

	test("store, return and update their type and content", async () => {
		const token = await api.signedInAccount();

		const created = await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data } });
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({ kind, data });
		expect((await api.request("GET", `/passwords/${created.body.id}`, { token })).body).toMatchObject({ kind, data });

		const plain = await api.request("POST", "/passwords", { token, body: entry() });
		expect(plain.body).toMatchObject({ kind: "", data: "" });

		expect((await api.request("PATCH", "/passwords", { token, body: { passwords: [{ id: created.body.id, data: "e".repeat(50) }] } })).status).toBe(204);
		expect((await api.request("GET", `/passwords/${created.body.id}`, { token })).body).toMatchObject({ kind, data: "e".repeat(50) });

		expect((await api.request("POST", "/passwords/import", { token, body: { passwords: [{ ...entry(), kind, data }] } })).body).toEqual({ imported: 1 });
		const listed = (await api.request("GET", "/passwords", { token })).body.passwords;
		expect(listed.filter((item: { kind: string }) => item.kind === kind)).toHaveLength(2);
	});

	test("limit the content to 140000 encrypted characters", async () => {
		const token = await api.signedInAccount();

		expect((await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data: "d".repeat(140_000) } })).status).toBe(201);
		expect(
			api.expectFailure(await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data: "d".repeat(140_001) } }), 422, "VALIDATION_FAILED")
				.details,
		).toEqual({ field: "data" });
		expect(
			api.expectFailure(await api.request("POST", "/passwords", { token, body: { ...entry(), kind: "short", data } }), 422, "VALIDATION_FAILED").details,
		).toEqual({ field: "kind" });
	});

	test("are re-encrypted with the master password and never left behind", async () => {
		const token = await api.signedInAccount();
		const item = (await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data } })).body.id;
		const login = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;

		const missing = await api.request("PUT", "/account/master-password", {
			token,
			body: {
				password: clientHash,
				newPassword: otherClientHash,
				kdf,
				passwords: [
					{ id: item, ...entry() },
					{ id: login, ...entry() },
				],
			},
		});
		api.expectFailure(missing, 409, "ITEMS_NOT_SENT");
		await api.signIn("testuser", clientHash);
		expect((await fixture.database.getPassword("testuser", item))?.data).toBe(data);

		const changed = await api.request("PUT", "/account/master-password", {
			token,
			body: {
				password: clientHash,
				newPassword: otherClientHash,
				kdf,
				passwords: [
					{ id: item, ...entry({ kind: otherEncryptedValue, data: otherEncryptedValue }) },
					{ id: login, ...entry() },
				],
			},
		});
		expect(changed.status).toBe(200);
		expect(await fixture.database.getPassword("testuser", item)).toMatchObject({ kind: otherEncryptedValue, data: otherEncryptedValue });
	});

	test("are protected from older clients that change the master password", async () => {
		const token = await api.signedInAccount();
		const item = (await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data } })).body.id;
		const before = await fixture.database.findUser("testuser");

		const passwords = JSON.stringify([{ id: item, ...entry(), folder: "", favorite: "", otp: "" }]);
		const response = await expectError(
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: { otp: "", new_password: otherClientHash, kdf, passwords },
			}),
			36,
		);
		expect(String(response.info)).toContain("SSH or PGP");

		expect(await fixture.database.findUser("testuser")).toEqual(before);
		expect((await fixture.database.getPassword("testuser", item))?.data).toBe(data);
	});

	test("keep their content when an older client edits the login fields", async () => {
		const token = await api.signedInAccount();
		const item = (await api.request("POST", "/passwords", { token, body: { ...entry(), kind, data } })).body.id;
		const legacy = await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 0);

		expect((legacy.passwords as { kind: string }[])[0]).toMatchObject({ kind, data });
		await expectError(
			fixture.apiRequest("editPassword", {
				username: "testuser",
				password: String(legacy.token),
				fields: { password_id: String(item), ...entry({ website: otherEncryptedValue }) },
			}),
			0,
		);

		expect(await fixture.database.getPassword("testuser", item)).toMatchObject({ website: otherEncryptedValue, kind, data });
	});
});
