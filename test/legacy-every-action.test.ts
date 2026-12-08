import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { clientHash, createFixture, encryptedFields, json, type Fixture } from "./helpers.ts";

const signedActions = [
	"getPasswords",
	"savePassword",
	"importPasswords",
	"editPassword",
	"deletePassword",
	"deletePasswords",
	"deleteAccount",
	"enable2fa",
	"disable2fa",
	"addYubiKey",
	"removeYubiKey",
	"upgradeAccount",
];
const allActions = [...signedActions, "getInfo", "getStats", "getToken", "createAccount", "forgotUsername", "getReport", "getKdf", "changeMasterPassword"];

const nastyFields: Record<string, string>[] = [
	{},
	{ website: "", username: "", password: "", message: "", password_id: "", id: "", license: "", email: "", otp: "", kdf: "", passwords: "", new_password: "" },
	{
		website: "x".repeat(20_000),
		password_id: "-1",
		id: "c".repeat(44),
		license: "x".repeat(29),
		email: "not an email",
		otp: "x".repeat(44),
		kdf: "$argon2id$",
		passwords: "[{]",
	},
	{
		password_id: "99999999999999999999",
		passwords: JSON.stringify([{ id: "x" }, null, 5]),
		new_password: "z".repeat(128),
		kdf: "$argon2id$v=19$m=1,t=1,p=1$AAAAAAAAAAAAAAAAAAAAAA",
	},
	{ __proto__: "x", constructor: "y", "website[]": "a", username: "\u0000￿", message: "<script>alert(1)</script>" },
];

let fixture: Fixture;
let token: string;
let accounts = 0;

beforeAll(async () => {
	fixture = await createFixture({ limiterEnabled: false });
	token = await fixture.createAuthenticatedAccount();
});

afterAll(async () => {
	await fixture.close();
});

async function freshToken(): Promise<{ username: string; token: string }> {
	accounts += 1;
	const username = `legacyfuzz${accounts}`;
	return { username, token: await fixture.createAuthenticatedAccount(username) };
}

describe("every legacy action", () => {
	test("is listed here", async () => {
		for (const action of allActions) expect((await json(await fixture.apiRequest(action))).error).not.toBe(401);
		expect((await json(await fixture.apiRequest("doesNotExist"))).error).toBe(401);
	});

	for (const action of signedActions) {
		test(`${action} refuses a wrong or missing token`, async () => {
			for (const password of ["", "x".repeat(64), `${token.slice(0, 63)}${token.endsWith("0") ? "1" : "0"}`, clientHash]) {
				const body = await json(
					await fixture.apiRequest(action, {
						username: "testuser",
						password,
						fields: { ...encryptedFields(), password_id: "1", id: "c".repeat(44), license: "x".repeat(29) },
					}),
				);
				expect([25, 403, 5, 1]).toContain(body.error as number);
			}

			const otherAddress = await json(
				await fixture.apiRequest(action, {
					username: "testuser",
					password: token,
					ip: "198.51.100.200",
					fields: { ...encryptedFields(), password_id: "1", id: "c".repeat(44), license: "x".repeat(29) },
				}),
			);
			expect([25, 403]).toContain(otherAddress.error as number);
		});
	}

	for (const action of allActions) {
		test(`${action} never fails on the server for strange input`, async () => {
			const account = await freshToken();

			for (const fields of nastyFields) {
				const response = await fixture.apiRequest(action, { username: account.username, password: account.token, fields });
				expect(response.status).toBeLessThan(500);
				const body = await json(response);
				expect(body.error, JSON.stringify(fields).slice(0, 80)).not.toBe(505);
				expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			}

			for (const rawBody of ["", "{", "[[[[", "null", JSON.stringify({ passwords: "x" })]) {
				const body = await json(await fixture.apiRequest(action, { username: account.username, password: account.token, rawBody }));
				expect(body.error).not.toBe(505);
			}
		});
	}
});

describe("legacy items of another account", () => {
	test("cannot be edited or deleted by id", async () => {
		const owner = await freshToken();
		const intruder = await freshToken();
		expect((await json(await fixture.apiRequest("savePassword", { username: owner.username, password: owner.token, fields: encryptedFields() }))).error).toBe(
			0,
		);
		const [item] = await fixture.database.getPasswords(owner.username);

		const edit = await json(
			await fixture.apiRequest("editPassword", {
				username: intruder.username,
				password: intruder.token,
				fields: { ...encryptedFields({ website: "y".repeat(36) }), password_id: String(item!.id) },
			}),
		);
		expect(edit.error).not.toBe(0);
		const remove = await json(
			await fixture.apiRequest("deletePassword", { username: intruder.username, password: intruder.token, fields: { password_id: String(item!.id) } }),
		);
		expect(remove.error).not.toBe(0);

		const [kept] = await fixture.database.getPasswords(owner.username);
		expect(kept).toEqual(item);
	});
});
