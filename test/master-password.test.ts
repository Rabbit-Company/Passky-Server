import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { generateTOTP } from "@rabbit-company/totp";

import { clientHash, createFixture, encryptedFields, encryptedValue, expectError, otherClientHash, otherEncryptedValue, type Fixture } from "./helpers.ts";

const kdf = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg";
const otherKdf = "$argon2id$v=19$m=131072,t=4,p=2$b3RoZXJyYW5kb21zYWx0MQ";
const newClientHash = "c".repeat(128);

let fixture: Fixture;

beforeEach(async () => {
	fixture = await createFixture();
});

afterEach(async () => {
	await fixture.close();
});

async function savePasswords(token: string, amount: number, username = "testuser"): Promise<number[]> {
	for (let index = 0; index < amount; index += 1) {
		await expectError(fixture.apiRequest("savePassword", { username, password: token, fields: encryptedFields() }), 0);
	}

	const listed = await expectError(fixture.apiRequest("getPasswords", { username, password: token }), 0);

	return (listed.passwords as Array<{ id: number }>).map((entry) => entry.id);
}

function reencrypted(ids: number[], value = otherEncryptedValue) {
	return ids.map((id) => ({ id, website: value, username: value, password: value, message: value, folder: value, favorite: value, otp: value }));
}

function changeMasterPassword(
	overrides: Partial<Record<"otp" | "new_password" | "kdf" | "passwords", string>> = {},
	password = clientHash,
	username = "testuser",
) {
	return fixture.apiRequest("changeMasterPassword", {
		username,
		password,
		fields: {
			otp: "",
			new_password: newClientHash,
			kdf,
			passwords: "[]",
			...overrides,
		},
	});
}

async function storedPasswords(username = "testuser") {
	return fixture.database.getPasswords(username);
}

describe("key derivation parameters", () => {
	test("reports legacy derivation for existing and unknown accounts", async () => {
		await fixture.createAccount();

		expect(await expectError(fixture.apiRequest("getKdf", { fields: { username: "testuser" } }), 0)).toMatchObject({ kdf: null });
		expect(await expectError(fixture.apiRequest("getKdf", { fields: { username: "nobodyhere" } }), 0)).toMatchObject({ kdf: null });
	});

	test("stores parameters given at registration and returns them case-insensitively", async () => {
		await expectError(fixture.apiRequest("createAccount", { username: "TestUser", password: clientHash, fields: { email: "test@example.com", kdf } }), 0);

		expect(await expectError(fixture.apiRequest("getKdf", { fields: { username: "TESTUSER" } }), 0)).toMatchObject({ kdf });
		expect((await fixture.database.findUser("testuser"))?.kdf).toBe(kdf);
	});

	test("returns parameters together with the token", async () => {
		await expectError(fixture.apiRequest("createAccount", { username: "testuser", password: clientHash, fields: { email: "test@example.com", kdf } }), 0);

		const login = await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 8);
		expect(login.kdf).toBe(kdf);

		await fixture.createAccount("legacyuser");
		const legacyLogin = await expectError(fixture.apiRequest("getToken", { username: "legacyuser", password: clientHash, fields: { otp: "" } }), 8);
		expect(legacyLogin.kdf).toBeNull();
	});

	test("validates the username and requires it", async () => {
		await expectError(fixture.apiRequest("getKdf", { fields: { username: "bad user" } }), 12);
		await expectError(fixture.apiRequest("getKdf", { fields: {} }), 403);
	});

	test.each([
		["another algorithm", "$argon2i$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["another version", "$argon2id$v=16$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["too little memory", "$argon2id$v=19$m=19455,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["too much memory", "$argon2id$v=19$m=262145,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["a single iteration", "$argon2id$v=19$m=65536,t=1,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["too many iterations", "$argon2id$v=19$m=65536,t=17,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["no parallelism", "$argon2id$v=19$m=65536,t=3,p=0$c29tZXJhbmRvbXNhbHQxMg"],
		["too much parallelism", "$argon2id$v=19$m=65536,t=3,p=17$c29tZXJhbmRvbXNhbHQxMg"],
		["a short salt", "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ"],
		["a long salt", "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMgQ"],
		["a padded salt", "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQx=="],
		["a digest", "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg$CTFhFdXPJO1aFaMaO6Mm5c8y7cJHAph8ArZWb2GRPPc"],
		["a trailing newline", `${"$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg"}\n`],
		["reordered parameters", "$argon2id$v=19$t=3,m=65536,p=4$c29tZXJhbmRvbXNhbHQxMg"],
		["an empty value", ""],
	])("rejects registration with %s", async (_reason, invalid) => {
		await expectError(
			fixture.apiRequest("createAccount", { username: "testuser", password: clientHash, fields: { email: "test@example.com", kdf: invalid } }),
			35,
		);
		expect(await fixture.database.findUser("testuser")).toBeNull();
	});

	test("accepts the limits themselves", async () => {
		const lowest = "$argon2id$v=19$m=19456,t=2,p=1$c29tZXJhbmRvbXNhbHQxMg";
		const highest = "$argon2id$v=19$m=262144,t=16,p=16$c29tZXJhbmRvbXNhbHQxMg";

		await expectError(
			fixture.apiRequest("createAccount", { username: "lowestuser", password: clientHash, fields: { email: "a@example.com", kdf: lowest } }),
			0,
		);
		await expectError(
			fixture.apiRequest("createAccount", { username: "highestuser", password: clientHash, fields: { email: "b@example.com", kdf: highest } }),
			0,
		);
	});
});

describe("changing the master password", () => {
	test("re-encrypts every password, keeps their ids and replaces the login", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 3);

		await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted(ids)) }), 0);

		const stored = await storedPasswords();
		expect(stored.map((entry) => entry.id)).toEqual(ids);
		expect(stored.every((entry) => entry.website === otherEncryptedValue && entry.message === otherEncryptedValue)).toBe(true);

		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 2);
		const login = await expectError(fixture.apiRequest("getToken", { username: "testuser", password: newClientHash, fields: { otp: "" } }), 0);
		expect(login.kdf).toBe(kdf);
		expect((login.passwords as unknown[]).length).toBe(3);
	});

	test("works for an account without passwords", async () => {
		await fixture.createAccount();

		await expectError(changeMasterPassword(), 0);
		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: newClientHash, fields: { otp: "" } }), 8);
	});

	test("can change the parameters of an account that already has them", async () => {
		await expectError(fixture.apiRequest("createAccount", { username: "testuser", password: clientHash, fields: { email: "test@example.com", kdf } }), 0);

		await expectError(changeMasterPassword({ kdf: otherKdf }), 0);
		expect(await expectError(fixture.apiRequest("getKdf", { fields: { username: "testuser" } }), 0)).toMatchObject({ kdf: otherKdf });
	});

	test("signs out every session", async () => {
		const firstToken = await fixture.createAuthenticatedAccount("testuser", clientHash, "192.0.2.10");
		const secondToken = await fixture.getToken("testuser", clientHash, "198.51.100.20");

		await expectError(changeMasterPassword(), 0);

		await expectError(fixture.apiRequest("getPasswords", { username: "testuser", password: firstToken, ip: "192.0.2.10" }), 25);
		await expectError(fixture.apiRequest("getPasswords", { username: "testuser", password: secondToken, ip: "198.51.100.20" }), 25);
		await expectError(fixture.apiRequest("savePassword", { username: "testuser", password: firstToken, ip: "192.0.2.10", fields: encryptedFields() }), 25);
	});

	test("requires the current master password", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 1);

		await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted(ids)) }, otherClientHash), 2);
		await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted(ids)) }, clientHash, "nobodyhere"), 1);
		await expectError(changeMasterPassword({}, "short"), 5);
		await expectError(changeMasterPassword({}, clientHash, "bad user"), 12);

		expect((await storedPasswords())[0]?.website).toBe(encryptedValue);
		await expectError(fixture.apiRequest("getPasswords", { username: "testuser", password: token }), 0);
	});

	test("requires the second factor when it is enabled", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const enabled = await expectError(fixture.apiRequest("enable2fa", { username: "testuser", password: token, fields: {} }), 0);

		await expectError(changeMasterPassword({ otp: "" }), 19);
		await expectError(changeMasterPassword({ otp: "000000" }), 19);
		await expectError(changeMasterPassword({ otp: await generateTOTP(String(enabled.secret)) }), 0);
	});

	test.each([
		["new_password", "short", 5],
		["new_password", "z".repeat(127), 5],
		["kdf", "$argon2id$v=19$m=1024,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg", 35],
		["kdf", "", 35],
		["passwords", "not json", 14],
		["passwords", "{}", 14],
		["passwords", "null", 14],
		["passwords", "[null]", 14],
		["passwords", '["text"]', 14],
	])("rejects %s set to %p", async (field, value, error) => {
		await fixture.createAccount();

		await expectError(changeMasterPassword({ [field]: value }), error);
		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 8);
	});

	test.each([
		["a missing id", { website: otherEncryptedValue, username: otherEncryptedValue, password: otherEncryptedValue, message: otherEncryptedValue }],
		["a text id", { id: "1", website: otherEncryptedValue, username: otherEncryptedValue, password: otherEncryptedValue, message: otherEncryptedValue }],
		["a fractional id", { id: 1.5, website: otherEncryptedValue, username: otherEncryptedValue, password: otherEncryptedValue, message: otherEncryptedValue }],
		["a zero id", { id: 0, website: otherEncryptedValue, username: otherEncryptedValue, password: otherEncryptedValue, message: otherEncryptedValue }],
		["a negative id", { id: -1, website: otherEncryptedValue, username: otherEncryptedValue, password: otherEncryptedValue, message: otherEncryptedValue }],
	])("rejects an entry with %s", async (_reason, entry) => {
		const token = await fixture.createAuthenticatedAccount();
		await savePasswords(token, 1);

		await expectError(changeMasterPassword({ passwords: JSON.stringify([entry]) }), 10);
		expect((await storedPasswords())[0]?.website).toBe(encryptedValue);
	});

	test.each([
		["website", 300],
		["username", 301],
		["password", 302],
		["message", 303],
	])("rejects an invalid encrypted %s", async (field, error) => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 1);
		const entries = reencrypted(ids).map((entry) => ({ ...entry, [field]: "short" }));

		await expectError(changeMasterPassword({ passwords: JSON.stringify(entries) }), error);
		expect((await storedPasswords())[0]?.website).toBe(encryptedValue);
	});

	test("refuses when passwords are missing, duplicated or unknown and changes nothing", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 3);
		const [first, second, third] = ids as [number, number, number];

		for (const submitted of [[first, second], [first, second, third, third + 1000], [first, second, second], [first, second, third + 1000], []]) {
			await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted(submitted)) }), 34);
		}

		expect((await storedPasswords()).every((entry) => entry.website === encryptedValue)).toBe(true);
		await expectError(fixture.apiRequest("getToken", { username: "testuser", password: clientHash, fields: { otp: "" } }), 0);
		expect((await fixture.database.findUser("testuser"))?.kdf).toBeNull();
	});

	test("can not touch passwords of another account", async () => {
		const ownToken = await fixture.createAuthenticatedAccount();
		const ownIds = await savePasswords(ownToken, 1);
		const otherToken = await fixture.createAuthenticatedAccount("otheruser", otherClientHash);
		const otherIds = await savePasswords(otherToken, 1, "otheruser");

		await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted([...ownIds, ...otherIds])) }), 34);
		await expectError(changeMasterPassword({ passwords: JSON.stringify(reencrypted(otherIds)) }), 34);

		expect((await storedPasswords("otheruser"))[0]?.website).toBe(encryptedValue);
		await expectError(fixture.apiRequest("getPasswords", { username: "otheruser", password: otherToken }), 0);
	});

	test("signs out sessions even when the vault changed in the meantime", async () => {
		const token = await fixture.createAuthenticatedAccount();
		await savePasswords(token, 1);

		await expectError(changeMasterPassword({ passwords: "[]" }), 34);
		await expectError(fixture.apiRequest("getPasswords", { username: "testuser", password: token }), 25);
	});

	test("is limited like other account actions", async () => {
		await fixture.close();
		fixture = await createFixture({ limiterEnabled: true, limiterWindows: { getKdf: 60, changeMasterPassword: 60 } });
		await fixture.createAccount();

		await expectError(fixture.apiRequest("getKdf", { fields: { username: "testuser" } }), 0);
		await expectError(fixture.apiRequest("getKdf", { fields: { username: "testuser" } }), 429);
		await expectError(changeMasterPassword(), 0);
		await expectError(changeMasterPassword({}, newClientHash), 429);
	});
});

describe("changeMasterPassword in the database", () => {
	test("leaves every row untouched when the ids do not match", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 2);
		const before = await fixture.database.findUser("testuser");

		expect(await fixture.database.changeMasterPassword("testuser", "new-server-hash", kdf, reencrypted(ids.slice(0, 1)))).toBe("vault-changed");

		expect(await fixture.database.findUser("testuser")).toEqual(before);
		expect((await storedPasswords()).every((entry) => entry.website === encryptedValue)).toBe(true);
	});

	test("updates every row and the account together", async () => {
		const token = await fixture.createAuthenticatedAccount();
		const ids = await savePasswords(token, 2);

		expect(await fixture.database.changeMasterPassword("testuser", "new-server-hash", kdf, reencrypted(ids))).toBe("changed");

		const user = await fixture.database.findUser("testuser");
		expect(user?.password).toBe("new-server-hash");
		expect(user?.kdf).toBe(kdf);
		expect((await storedPasswords()).every((entry) => entry.website === otherEncryptedValue)).toBe(true);
	});
});
