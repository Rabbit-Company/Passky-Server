import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { generateTOTP } from "@rabbit-company/totp";

import { clientHash, config, createApp, createFixture, expectError, otherClientHash, type Fixture } from "./helpers.ts";
import { SoftwareAuthenticator } from "./support/authenticator.ts";
import { entry, kdf, v1Client } from "./support/v1.ts";

const relyingParty = { rpId: "vault.passky.org", rpName: "Passky", origins: ["https://vault.passky.org"] };

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;

function yubiKeyOtp(publicId: string): string {
	return `${publicId}${"cbdefghijklnrtuv".repeat(2)}`;
}

function yubicoAnswers(status: string) {
	return spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		expect(url.hostname).toBe("127.0.0.1");

		return new Response(`otp=${url.searchParams.get("otp")}\r\nnonce=${url.searchParams.get("nonce")}\r\nstatus=${status}\r\n`);
	}) as typeof fetch);
}

beforeEach(async () => {
	fixture = await createFixture({ limiterEnabled: false }, { api: { webauthn: relyingParty } });
	api = v1Client(fixture);
});

afterEach(async () => {
	mock.restore();
	await fixture.close();
});

async function enableTotp(token: string): Promise<{ secret: string; backupCodes: string[] }> {
	const started = await api.request("POST", "/account/totp", { token, body: { password: clientHash } });
	expect(started.status).toBe(200);

	const confirmed = await api.request("POST", "/account/totp/confirm", { token, body: { code: await generateTOTP(started.body.secret) } });
	expect(confirmed.status).toBe(200);
	await fixture.api.cache.deletePrefix("totp-used:");

	return { secret: started.body.secret, backupCodes: confirmed.body.backupCodes };
}

async function registerKey(token: string, authenticator: SoftwareAuthenticator, name = "Blue key") {
	const options = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
	expect(options.status).toBe(200);

	return api.request("POST", "/account/security-keys", { token, body: { name, credential: await authenticator.register(options.body) } });
}

async function secondFactorChallenge(username = "testuser", password = clientHash) {
	const response = await api.request("POST", "/sessions", { body: { username, password } });
	return api.expectFailure(response, 401, "SECOND_FACTOR_REQUIRED").details;
}

describe("authenticator apps", () => {
	test("are set up in two steps and then required to sign in", async () => {
		const token = await api.signedInAccount();
		const started = await api.request("POST", "/account/totp", { token, body: { password: clientHash } });

		expect(started.body.secret).toMatch(/^[A-Z2-7]+$/);
		expect(started.body.uri).toStartWith("otpauth://totp/");
		expect(started.body.uri).toContain(started.body.secret);
		expect((await fixture.database.findUser("testuser"))?.["2fa_secret"]).toBeNull();

		api.expectFailure(await api.request("POST", "/account/totp/confirm", { token, body: { code: "12345" } }), 422, "VALIDATION_FAILED");
		const wrong = String((Number(await generateTOTP(started.body.secret)) + 500_000) % 1_000_000).padStart(6, "0");
		api.expectFailure(await api.request("POST", "/account/totp/confirm", { token, body: { code: wrong } }), 422, "INVALID_SECOND_FACTOR");

		const code = await generateTOTP(started.body.secret);
		const confirmed = await api.request("POST", "/account/totp/confirm", { token, body: { code } });
		expect(confirmed.status).toBe(200);
		expect(confirmed.body.backupCodes).toHaveLength(10);
		for (const backupCode of confirmed.body.backupCodes) expect(backupCode).toMatch(/^[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}$/);

		expect((await api.request("GET", "/account", { token })).body.secondFactor).toEqual({ totp: true, yubikeys: [], securityKeys: 0, backupCodes: 10 });
		api.expectFailure(await api.request("POST", "/account/totp", { token, body: { password: clientHash } }), 409, "TWO_FACTOR_ALREADY_ENABLED");

		expect(await secondFactorChallenge()).toEqual({ methods: ["totp", "backup-code"] });
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, otp: wrong } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, otp: code } }),
			401,
			"INVALID_SECOND_FACTOR",
		);

		await fixture.api.cache.deletePrefix("totp-used:");
		await api.signIn("testuser", clientHash, { otp: code });
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, otp: code } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
	});

	test("check the password before the second factor", async () => {
		const token = await api.signedInAccount();
		await enableTotp(token);

		api.expectFailure(await api.request("POST", "/sessions", { body: { username: "testuser", password: otherClientHash } }), 401, "INVALID_CREDENTIALS");
	});

	test("need a fresh setup after the pending secret expires", async () => {
		const token = await api.signedInAccount();
		const started = await api.request("POST", "/account/totp", { token, body: { password: clientHash } });
		await fixture.api.cache.delete("totp-pending:testuser");

		api.expectFailure(
			await api.request("POST", "/account/totp/confirm", { token, body: { code: await generateTOTP(started.body.secret) } }),
			409,
			"TOTP_SETUP_EXPIRED",
		);
	});

	test("keep working with legacy clients", async () => {
		const token = await api.signedInAccount();
		const { secret } = await enableTotp(token);

		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 19);
		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: await generateTOTP(secret) } }), 8);
	});

	test("are removed after confirming the master password", async () => {
		const token = await api.signedInAccount();
		await enableTotp(token);

		api.expectFailure(await api.request("DELETE", "/account/totp", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect((await api.request("DELETE", "/account/totp", { token, body: { password: clientHash } })).status).toBe(204);
		api.expectFailure(await api.request("DELETE", "/account/totp", { token, body: { password: clientHash } }), 404, "NOT_FOUND");

		const user = await fixture.database.findUser("testuser");
		expect(user?.["2fa_secret"]).toBeNull();
		expect(user?.backup_codes).toBeNull();
		await api.signIn();
	});
});

describe("backup codes", () => {
	test("sign in once each", async () => {
		const token = await api.signedInAccount();
		const { backupCodes } = await enableTotp(token);
		const [first, second] = backupCodes as [string, string];

		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, backupCode: "000000" } }),
			401,
			"INVALID_SECOND_FACTOR",
		);

		const login = await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, backupCode: first } });
		expect(login.body.account.secondFactor.backupCodes).toBe(9);
		const session = login.body.token;
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, backupCode: first } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
		await api.signIn("testuser", clientHash, { backupCode: ` ${second} ` });

		expect((await api.request("GET", "/account", { token: session })).body.secondFactor.backupCodes).toBe(8);
	});

	test("are replaced after confirming the master password", async () => {
		const token = await api.signedInAccount();

		api.expectFailure(await api.request("POST", "/account/backup-codes", { token, body: { password: clientHash } }), 409, "TWO_FACTOR_DISABLED");

		const { backupCodes } = await enableTotp(token);
		api.expectFailure(await api.request("POST", "/account/backup-codes", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");

		const replaced = await api.request("POST", "/account/backup-codes", { token, body: { password: clientHash } });
		expect(replaced.status).toBe(200);
		expect(replaced.body.backupCodes).toHaveLength(10);
		expect(replaced.body.backupCodes).not.toEqual(backupCodes);

		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, backupCode: backupCodes[0] } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
		await api.signIn("testuser", clientHash, { backupCode: replaced.body.backupCodes[0] });
	});
});

describe("YubiKeys", () => {
	test("are linked, used to sign in and unlinked", async () => {
		const token = await api.signedInAccount();
		yubicoAnswers("OK");

		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: "not-a-yubikey" } }),
			422,
			"VALIDATION_FAILED",
		);

		const linked = await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp("cccccccccccb") } });
		expect(linked.status).toBe(201);
		expect(linked.body.id).toBe("cccccccccccb");
		expect(linked.body.backupCodes).toHaveLength(10);

		const second = await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp("cccccccccccd") } });
		expect(second.body.backupCodes).toBeNull();
		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp("cccccccccccb") } }),
			409,
			"YUBIKEY_EXISTS",
		);

		expect(await secondFactorChallenge()).toEqual({ methods: ["yubikey", "backup-code"] });
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, otp: yubiKeyOtp("ccccccccccce") } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
		await api.signIn("testuser", clientHash, { otp: yubiKeyOtp("cccccccccccd") });

		api.expectFailure(await api.request("DELETE", "/account/yubikeys/cccccccccccb", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		api.expectFailure(await api.request("DELETE", "/account/yubikeys/ccccccccccce", { token, body: { password: clientHash } }), 404, "NOT_FOUND");
		expect((await api.request("DELETE", "/account/yubikeys/cccccccccccb", { token, body: { password: clientHash } })).status).toBe(204);
		expect((await api.request("GET", "/account", { token })).body.secondFactor.yubikeys).toEqual(["cccccccccccd"]);

		expect((await api.request("DELETE", "/account/yubikeys/cccccccccccd", { token, body: { password: clientHash } })).status).toBe(204);
		expect((await fixture.database.findUser("testuser"))?.backup_codes).toBeNull();
		await api.signIn();
	});

	test("are limited to five", async () => {
		const token = await api.signedInAccount();
		yubicoAnswers("OK");

		for (const id of ["cccccccccccb", "cccccccccccd", "ccccccccccce", "cccccccccccf", "cccccccccccg"]) {
			expect((await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp(id) } })).status).toBe(201);
		}

		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp("ccccccccccch") } }),
			409,
			"YUBIKEY_LIMIT_REACHED",
		);
	});

	test("need Yubico to accept the code", async () => {
		const token = await api.signedInAccount();
		yubicoAnswers("REPLAYED_OTP");

		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { password: clientHash, otp: yubiKeyOtp("cccccccccccb") } }),
			422,
			"INVALID_SECOND_FACTOR",
		);
		expect((await fixture.database.findUser("testuser"))?.yubico_otp).toBeNull();
	});
});

describe("security keys", () => {
	test("are registered with a name and listed", async () => {
		const token = await api.signedInAccount();
		const authenticator = await SoftwareAuthenticator.create();

		const options = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
		expect(options.body.rp).toEqual({ id: "vault.passky.org", name: "Passky" });
		expect(options.body.user.name).toBe("testuser");
		expect(options.body.excludeCredentials).toEqual([]);

		const registered = await api.request("POST", "/account/security-keys", {
			token,
			body: { name: "  Blue key  ", credential: await authenticator.register(options.body) },
		});
		expect(registered.status).toBe(201);
		expect(registered.body.securityKey).toEqual({
			id: expect.stringMatching(/^[0-9a-f]{64}$/),
			name: "Blue key",
			transports: ["usb", "nfc"],
			created: expect.any(String),
			lastUsed: null,
		});
		expect(registered.body.backupCodes).toHaveLength(10);

		expect((await api.request("GET", "/account/security-keys", { token })).body).toEqual({ securityKeys: [registered.body.securityKey] });
		expect((await api.request("GET", "/account", { token })).body.secondFactor).toEqual({ totp: false, yubikeys: [], securityKeys: 1, backupCodes: 10 });

		const next = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
		expect(next.body.excludeCredentials).toEqual([{ type: "public-key", id: expect.any(String), transports: ["usb", "nfc"] }]);
	});

	test("use the same user handle for an account every time", async () => {
		const token = await api.signedInAccount();
		const first = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
		const second = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });

		expect(first.body.user.id).toBe(second.body.user.id);
		expect(first.body.challenge).not.toBe(second.body.challenge);
		expect(first.body.user.id).not.toContain("testuser");
	});

	test("sign in as a second factor", async () => {
		const token = await api.signedInAccount();
		const authenticator = await SoftwareAuthenticator.create("EdDSA");
		const { body } = await registerKey(token, authenticator);

		const challenge = await secondFactorChallenge();
		expect(challenge.methods).toEqual(["security-key", "backup-code"]);
		expect(challenge.securityKey.rpId).toBe("vault.passky.org");
		expect(challenge.securityKey.allowCredentials).toHaveLength(1);

		const assertion = await authenticator.authenticate(challenge.securityKey);
		const session = await api.signIn("testuser", clientHash, { securityKey: assertion });

		const [stored] = await fixture.database.webauthnCredentials("testuser");
		expect(stored?.sign_count).toBe(1);
		expect(stored?.last_used).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect((await api.request("GET", "/account/security-keys", { token: session })).body.securityKeys[0].id).toBe(body.securityKey.id);

		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: assertion } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
	});

	test("refuse every challenge only once", async () => {
		const token = await api.signedInAccount();
		const authenticator = await SoftwareAuthenticator.create();
		await registerKey(token, authenticator);

		const challenge = await secondFactorChallenge();
		const assertion = await authenticator.authenticate(challenge.securityKey, { origin: "https://evil.example" });
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: assertion } }),
			401,
			"INVALID_SECOND_FACTOR",
		);

		const honest = await authenticator.authenticate(challenge.securityKey);
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: honest } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
	});

	test("refuse keys of other accounts, unknown keys and cloned keys", async () => {
		const token = await api.signedInAccount();
		const authenticator = await SoftwareAuthenticator.create();
		await registerKey(token, authenticator);

		const other = await api.signedInAccount("otheruser");
		const otherAuthenticator = await SoftwareAuthenticator.create();
		await registerKey(other, otherAuthenticator);

		const stranger = await SoftwareAuthenticator.create();
		const forOther = await secondFactorChallenge("otheruser");
		api.expectFailure(
			await api.request("POST", "/sessions", {
				body: { username: "otheruser", password: clientHash, securityKey: await authenticator.authenticate(forOther.securityKey) },
			}),
			401,
			"INVALID_SECOND_FACTOR",
		);

		const forStranger = await secondFactorChallenge();
		api.expectFailure(
			await api.request("POST", "/sessions", {
				body: { username: "testuser", password: clientHash, securityKey: await stranger.authenticate(forStranger.securityKey) },
			}),
			401,
			"INVALID_SECOND_FACTOR",
		);

		await api.signIn("testuser", clientHash, { securityKey: await authenticator.authenticate((await secondFactorChallenge()).securityKey) });
		await api.signIn("testuser", clientHash, { securityKey: await authenticator.authenticate((await secondFactorChallenge()).securityKey) });

		const cloned = await authenticator.authenticate((await secondFactorChallenge()).securityKey, { signCount: 1 });
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: cloned } }),
			401,
			"INVALID_SECOND_FACTOR",
		);
	});

	test("refuse malformed security key answers", async () => {
		const token = await api.signedInAccount();
		await registerKey(token, await SoftwareAuthenticator.create());
		await secondFactorChallenge();

		for (const securityKey of [{}, { rawId: 5 }, { rawId: "AAAA", id: "AAAA", response: {} }]) {
			api.expectFailure(
				await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey } }),
				401,
				"INVALID_SECOND_FACTOR",
			);
		}
		api.expectFailure(
			await api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: "text" } }),
			422,
			"VALIDATION_FAILED",
		);
	});

	test("refuse registrations that do not match the challenge", async () => {
		const token = await api.signedInAccount();
		const authenticator = await SoftwareAuthenticator.create();

		api.expectFailure(
			await api.request("POST", "/account/security-keys", {
				token,
				body: {
					name: "Key",
					credential: await authenticator.register(
						(await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } })).body,
						{ origin: "https://evil.example" },
					),
				},
			}),
			422,
			"VALIDATION_FAILED",
		);

		const options = (await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } })).body;
		const response = await authenticator.register(options);
		api.expectFailure(await api.request("POST", "/account/security-keys", { token, body: { name: "", credential: response } }), 422, "VALIDATION_FAILED");
		api.expectFailure(
			await api.request("POST", "/account/security-keys", { token, body: { name: "x".repeat(65), credential: response } }),
			422,
			"VALIDATION_FAILED",
		);
		expect((await api.request("POST", "/account/security-keys", { token, body: { name: "Key", credential: response } })).status).toBe(201);
		api.expectFailure(
			await api.request("POST", "/account/security-keys", { token, body: { name: "Key", credential: response } }),
			409,
			"WEBAUTHN_CHALLENGE_EXPIRED",
		);

		const again = await authenticator.register((await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } })).body);
		api.expectFailure(await api.request("POST", "/account/security-keys", { token, body: { name: "Again", credential: again } }), 409, "SECURITY_KEY_EXISTS");
	});

	test("are limited to ten per account", async () => {
		const token = await api.signedInAccount();
		for (let index = 0; index < 10; index++) expect((await registerKey(token, await SoftwareAuthenticator.create(), `Key ${index}`)).status).toBe(201);

		api.expectFailure(
			await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } }),
			409,
			"SECURITY_KEY_LIMIT_REACHED",
		);
	});

	test("are renamed and removed", async () => {
		const token = await api.signedInAccount();
		const { body } = await registerKey(token, await SoftwareAuthenticator.create());
		const id = body.securityKey.id;

		const renamed = await api.request("PATCH", `/account/security-keys/${id}`, { token, body: { name: "Office key" } });
		expect(renamed.status).toBe(200);
		expect(renamed.body.name).toBe("Office key");
		api.expectFailure(await api.request("PATCH", `/account/security-keys/${id}`, { token, body: { name: " " } }), 422, "VALIDATION_FAILED");
		api.expectFailure(await api.request("PATCH", `/account/security-keys/${"0".repeat(64)}`, { token, body: { name: "Other" } }), 404, "NOT_FOUND");

		const other = await api.signedInAccount("otheruser");
		api.expectFailure(await api.request("PATCH", `/account/security-keys/${id}`, { token: other, body: { name: "Stolen" } }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("DELETE", `/account/security-keys/${id}`, { token: other, body: { password: clientHash } }), 404, "NOT_FOUND");

		api.expectFailure(await api.request("DELETE", `/account/security-keys/${id}`, { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect((await api.request("DELETE", `/account/security-keys/${id}`, { token, body: { password: clientHash } })).status).toBe(204);

		expect(await fixture.database.hasWebauthnCredentials("testuser")).toBe(false);
		expect((await fixture.database.findUser("testuser"))?.backup_codes).toBeNull();
		await api.signIn();
	});

	test("keep protecting accounts when the server turns security keys off", async () => {
		const token = await api.signedInAccount();
		const { body } = await registerKey(token, await SoftwareAuthenticator.create());
		const disabled = createApp(fixture.database, fixture.maintenance, { logging: false, api: { webauthn: null } });
		const request = (payload: Record<string, unknown>) =>
			disabled.app.handle(
				new Request("http://passky.test/api/v1/sessions", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ username: "testuser", password: clientHash, ...payload }),
				}),
			);

		try {
			const challenge = (await (await request({})).json()) as { error: { code: string; details: unknown } };
			expect(challenge.error).toMatchObject({ code: "SECOND_FACTOR_REQUIRED", details: { methods: ["security-key", "backup-code"] } });

			expect((await request({ securityKey: { rawId: "AAAA" } })).status).toBe(401);
			expect((await request({ backupCode: body.backupCodes[0] })).status).toBe(201);
		} finally {
			disabled.legacyApi.close();
			disabled.api.cache.close();
		}
	});

	test("report when the server has them turned off", async () => {
		const disabled = await createFixture({ limiterEnabled: false }, { api: { webauthn: null } });
		const client = v1Client(disabled);

		try {
			const token = await client.signedInAccount();
			client.expectFailure(await client.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } }), 503, "WEBAUTHN_DISABLED");
			expect((await client.request("GET", "/server")).body.features.securityKeys).toBe(false);
		} finally {
			await disabled.close();
		}
	});

	test("block legacy sign in when they are the only second factor", async () => {
		const token = await api.signedInAccount();
		await registerKey(token, await SoftwareAuthenticator.create());

		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 19);
		await expectError(
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: { otp: "", new_password: otherClientHash, kdf, passwords: "[]" },
			}),
			19,
		);

		const { secret } = await enableTotp(token);
		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: await generateTOTP(secret) } }), 8);
	});

	test("work from the desktop app with its own origin", async () => {
		const { DESKTOP_APP_ORIGIN, configuredWebAuthn } = await import("../src/app.ts");
		const webauthn = config.webauthn as { rpId: string; origins: string[] };
		const saved = { rpId: webauthn.rpId, origins: webauthn.origins };

		try {
			webauthn.rpId = "vault.passky.org";
			webauthn.origins = [];
			expect(configuredWebAuthn()!.origins).toEqual(["https://vault.passky.org", DESKTOP_APP_ORIGIN]);

			webauthn.origins = ["https://vault.passky.org"];
			expect(configuredWebAuthn()!.origins).toEqual(["https://vault.passky.org"]);
		} finally {
			Object.assign(webauthn, saved);
		}

		const desktop = await createFixture(
			{ limiterEnabled: false },
			{ api: { webauthn: { ...relyingParty, origins: ["https://vault.passky.org", DESKTOP_APP_ORIGIN] } } },
		);
		const client = v1Client(desktop);

		try {
			const token = await client.signedInAccount();
			const app = await SoftwareAuthenticator.create("ES256", DESKTOP_APP_ORIGIN);
			const options = await client.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
			expect(
				(await client.request("POST", "/account/security-keys", { token, body: { name: "Desktop key", credential: await app.register(options.body) } })).status,
			).toBe(201);

			const challenge = (await client.request("POST", "/sessions", { body: { username: "testuser", password: clientHash } })).body.error.details;
			expect(
				(
					await client.request("POST", "/sessions", {
						body: { username: "testuser", password: clientHash, securityKey: await app.authenticate(challenge.securityKey) },
					})
				).status,
			).toBe(201);

			const second = (await client.request("POST", "/sessions", { body: { username: "testuser", password: clientHash } })).body.error.details;
			const spoofed = await app.authenticate(second.securityKey, { origin: "passky-app://other" });
			client.expectFailure(
				await client.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, securityKey: spoofed } }),
				401,
				"INVALID_SECOND_FACTOR",
			);
		} finally {
			await desktop.close();
		}
	});

	test("are removed with the account", async () => {
		const token = await api.signedInAccount();
		await registerKey(token, await SoftwareAuthenticator.create());
		await api.request("POST", "/passwords", { token, body: entry() });

		expect((await api.request("DELETE", "/account", { token, body: { password: clientHash } })).status).toBe(204);
		expect(await fixture.database.hasWebauthnCredentials("testuser")).toBe(false);
	});
});
