import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { generateTOTP } from "@rabbit-company/totp";

import { SECOND_FACTOR_FAILURES } from "../src/second-factor-guard.ts";
import { clientHash, config, createFixture, expectError, otherClientHash, type Fixture } from "./helpers.ts";
import { SoftwareAuthenticator } from "./support/authenticator.ts";
import { kdf, v1Client } from "./support/v1.ts";

const relyingParty = { rpId: "vault.passky.org", rpName: "Passky", origins: ["https://vault.passky.org"] };

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;

beforeEach(async () => {
	fixture = await createFixture({ limiterEnabled: false }, { api: { webauthn: relyingParty } });
	api = v1Client(fixture);
});

afterEach(async () => {
	mock.restore();
	await fixture.close();
});

function wrongCode(code: string): string {
	return String((Number(code) + 500_000) % 1_000_000).padStart(6, "0");
}

async function withTotp(token: string): Promise<{ secret: string; backupCodes: string[] }> {
	const started = await api.request("POST", "/account/totp", { token, body: { password: clientHash } });
	const confirmed = await api.request("POST", "/account/totp/confirm", { token, body: { code: await generateTOTP(started.body.secret) } });
	await fixture.api.cache.deletePrefix("totp-used:");

	return { secret: started.body.secret, backupCodes: confirmed.body.backupCodes };
}

const signIn = (extra: Record<string, unknown>) => api.request("POST", "/sessions", { body: { username: "testuser", password: clientHash, ...extra } });

describe("turning on two factor authentication", () => {
	test("needs the master password for an authenticator app", async () => {
		const token = await api.signedInAccount();

		api.expectFailure(await api.request("POST", "/account/totp", { token }), 415, "UNSUPPORTED_MEDIA_TYPE");
		api.expectFailure(await api.request("POST", "/account/totp", { token, body: {} }), 422, "VALIDATION_FAILED");
		api.expectFailure(await api.request("POST", "/account/totp", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect(await fixture.api.cache.get("totp-pending:testuser")).toBeNull();

		expect((await api.request("POST", "/account/totp", { token, body: { password: clientHash } })).status).toBe(200);
	});

	test("needs the master password for a YubiKey", async () => {
		const token = await api.signedInAccount();
		const yubico = spyOn(globalThis, "fetch");

		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { otp: `cccccccccccb${"cbdefghijklnrtuv".repeat(2)}` } }),
			422,
			"VALIDATION_FAILED",
		);
		api.expectFailure(
			await api.request("POST", "/account/yubikeys", { token, body: { password: otherClientHash, otp: `cccccccccccb${"cbdefghijklnrtuv".repeat(2)}` } }),
			403,
			"INVALID_PASSWORD",
		);
		expect(yubico).not.toHaveBeenCalled();
		expect((await fixture.database.findUser("testuser"))?.yubico_otp).toBeNull();
	});

	test("needs the master password for a security key", async () => {
		const token = await api.signedInAccount();

		api.expectFailure(await api.request("POST", "/account/security-keys/options", { token, body: { password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect(await fixture.api.cache.get("webauthn-register:testuser")).toBeNull();

		const authenticator = await SoftwareAuthenticator.create();
		api.expectFailure(
			await api.request("POST", "/account/security-keys", {
				token,
				body: { name: "Key", credential: { id: "x", rawId: "x", type: "public-key", response: {} } },
			}),
			409,
			"WEBAUTHN_CHALLENGE_EXPIRED",
		);

		const options = await api.request("POST", "/account/security-keys/options", { token, body: { password: clientHash } });
		expect(
			(await api.request("POST", "/account/security-keys", { token, body: { name: "Key", credential: await authenticator.register(options.body) } })).status,
		).toBe(201);
	});
});

describe("wrong second factor codes", () => {
	test(`lock the second step for an hour after ${SECOND_FACTOR_FAILURES} failures`, async () => {
		const token = await api.signedInAccount();
		const { secret } = await withTotp(token);

		for (let attempt = 0; attempt < SECOND_FACTOR_FAILURES; attempt += 1) {
			api.expectFailure(await signIn({ otp: wrongCode(await generateTOTP(secret)) }), 401, "INVALID_SECOND_FACTOR");
		}

		const locked = api.expectFailure(await signIn({ otp: await generateTOTP(secret) }), 429, "RATE_LIMITED");
		expect(locked.details.retryAfter).toBe(3600);
		api.expectFailure(await signIn({ backupCode: "anything" }), 429, "RATE_LIMITED");
		api.expectFailure(await signIn({}), 401, "SECOND_FACTOR_REQUIRED");
		api.expectFailure(await api.request("POST", "/sessions", { body: { username: "testuser", password: otherClientHash } }), 401, "INVALID_CREDENTIALS");
	});

	test("are forgotten after a successful sign in", async () => {
		const token = await api.signedInAccount();
		const { secret } = await withTotp(token);

		for (let attempt = 0; attempt < SECOND_FACTOR_FAILURES - 1; attempt += 1) {
			api.expectFailure(await signIn({ otp: wrongCode(await generateTOTP(secret)) }), 401, "INVALID_SECOND_FACTOR");
		}
		expect((await signIn({ otp: await generateTOTP(secret) })).status).toBe(201);
		api.expectFailure(await signIn({ otp: wrongCode(await generateTOTP(secret)) }), 401, "INVALID_SECOND_FACTOR");
	});

	test("count the same on the legacy API", async () => {
		const token = await api.signedInAccount();
		const { secret } = await withTotp(token);

		for (let attempt = 0; attempt < SECOND_FACTOR_FAILURES; attempt += 1) {
			await expectError(
				fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: wrongCode(await generateTOTP(secret)) } }),
				19,
			);
		}

		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: await generateTOTP(secret) } }), 429);
		api.expectFailure(await signIn({ otp: await generateTOTP(secret) }), 429, "RATE_LIMITED");
	});

	test("belong to one account only", async () => {
		const token = await api.signedInAccount();
		const { secret } = await withTotp(token);
		await api.signedInAccount("otheruser");

		for (let attempt = 0; attempt < SECOND_FACTOR_FAILURES; attempt += 1) {
			api.expectFailure(await signIn({ otp: wrongCode(await generateTOTP(secret)) }), 401, "INVALID_SECOND_FACTOR");
		}
		expect((await api.request("POST", "/sessions", { body: { username: "otheruser", password: clientHash } })).status).toBe(201);
	});
});

describe("one time codes", () => {
	test("sign in only once when two requests share a backup code", async () => {
		const token = await api.signedInAccount();
		const { backupCodes } = await withTotp(token);

		const results = await Promise.all(Array.from({ length: 5 }, () => signIn({ backupCode: backupCodes[0] })));
		expect(results.filter((result) => result.status === 201)).toHaveLength(1);
		expect((await fixture.database.findUser("testuser"))?.backup_codes?.split(";")).toHaveLength(9);
	});

	test("sign in only once when two requests share an authenticator code", async () => {
		const token = await api.signedInAccount();
		const { secret } = await withTotp(token);
		const code = await generateTOTP(secret);

		const results = await Promise.all(Array.from({ length: 5 }, () => signIn({ otp: code })));
		expect(results.filter((result) => result.status === 201)).toHaveLength(1);
	});
});

describe("backup codes", () => {
	test("are long, readable and accepted without dashes or in capitals", async () => {
		const token = await api.signedInAccount();
		const { backupCodes } = await withTotp(token);

		expect(backupCodes).toHaveLength(10);
		for (const code of backupCodes) expect(code).toMatch(/^[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}$/);

		expect((await signIn({ backupCode: backupCodes[0]!.replaceAll("-", "") })).status).toBe(201);
		expect((await signIn({ backupCode: ` ${backupCodes[1]!.toUpperCase()} ` })).status).toBe(201);
		api.expectFailure(await signIn({ backupCode: backupCodes[0] }), 401, "INVALID_SECOND_FACTOR");
	});

	test("from older servers keep working", async () => {
		const token = await api.signedInAccount();
		await withTotp(token);
		await fixture.database.updateBackupCodes("testuser", "123456;654321");

		expect((await signIn({ backupCode: "654321" })).status).toBe(201);
		expect((await fixture.database.findUser("testuser"))?.backup_codes).toBe("123456");
	});
});

describe("key derivation lookups", () => {
	test("give unknown usernames a stable answer that looks like a real account", async () => {
		await api.register();
		const decoy = (await api.request("GET", "/accounts/nobodyhere/kdf")).body.kdf;

		expect(decoy).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]{22}$/);
		expect(await fixture.database.setting("kdf-decoy-secret", () => "never used")).not.toBe("never used");
		expect((await api.request("GET", "/accounts/nobodyhere/kdf")).body.kdf).toBe(decoy);
	});
});

describe("registering at the same time", () => {
	test("never passes the account limit", async () => {
		const max = config.account.maxAccounts;
		(config.account as { maxAccounts: number }).maxAccounts = 3;

		try {
			const rest = await Promise.all(
				Array.from({ length: 10 }, (_, index) =>
					api.request("POST", "/accounts", { body: { username: `raceuser${index}`, email: `race${index}@example.com`, password: clientHash, kdf } }),
				),
			);
			const legacy = await Promise.all(
				Array.from({ length: 5 }, (_, index) =>
					fixture.apiRequest("createAccount", { username: `legacyrace${index}`, password: clientHash, fields: { email: `legacy${index}@example.com` } }),
				),
			);

			expect(rest.filter((reply) => reply.status === 201)).toHaveLength(3);
			expect(rest.filter((reply) => reply.status === 403)).toHaveLength(7);
			for (const reply of legacy) expect((await reply.json()).error).toBe(15);
			expect(await fixture.database.userCount()).toBe(3);
		} finally {
			(config.account as { maxAccounts: number }).maxAccounts = max;
		}
	});

	test("creates one account per username and answers the rest as taken", async () => {
		const rest = await Promise.all(
			Array.from({ length: 10 }, () =>
				api.request("POST", "/accounts", { body: { username: "sameuser", email: "same@example.com", password: clientHash, kdf } }),
			),
		);
		const legacy = await Promise.all(
			Array.from({ length: 10 }, () =>
				fixture.apiRequest("createAccount", { username: "otheruser", password: clientHash, fields: { email: "other@example.com" } }),
			),
		);
		const legacyErrors = await Promise.all(legacy.map(async (reply) => (await reply.json()).error));

		expect(rest.map((reply) => reply.status).sort()).toEqual([201, ...Array(9).fill(409)]);
		expect(legacyErrors.sort()).toEqual([0, ...Array(9).fill(4)]);
		expect(await fixture.database.userCount()).toBe(2);
	});
});
