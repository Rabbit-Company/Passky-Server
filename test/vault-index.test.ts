import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { clientHash, createFixture, encryptedFields, json, otherClientHash, otherEncryptedValue, type Fixture } from "./helpers.ts";
import { entry, v1Client } from "./support/v1.ts";

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;

beforeEach(async () => {
	fixture = await createFixture();
	api = v1Client(fixture);
});

afterEach(async () => {
	await fixture.close();
});

/** Stands in for an encrypted index. The server never reads it, so any base64 works. */
const sealed = (label: string) => btoa(`index ${label}`.padEnd(24, "."));

async function indexedAccount(): Promise<string> {
	const token = await api.signedInAccount();
	const saved = await api.request("PUT", "/passwords/index", { token, body: { index: { data: sealed("first"), revision: 0 } } });
	expect(saved.status).toBe(200);
	expect(saved.body).toEqual({ revision: 1 });
	return token;
}

describe("vault index", () => {
	test("is null until a client saves one, then comes back with its revision", async () => {
		const token = await api.signedInAccount();
		expect((await api.request("GET", "/passwords", { token })).body.index).toBeNull();

		await api.request("PUT", "/passwords/index", { token, body: { index: { data: sealed("first"), revision: 0 } } });
		expect((await api.request("GET", "/passwords", { token })).body.index).toEqual({ data: sealed("first"), revision: 1 });
	});

	test("answers a revision check without reading the full vault", async () => {
		const token = await indexedAccount();
		expect((await api.request("GET", "/passwords?since=1&check=1", { token })).body).toEqual({ unchanged: true, revision: 1 });
		await api.request("POST", "/passwords", { token, body: { ...entry(), index: { data: sealed("two"), revision: 1 } } });
		expect((await api.request("GET", "/passwords?since=1&check=1", { token })).body).toEqual({ unchanged: false, revision: 2 });
		expect((await api.request("GET", "/passwords?since=1", { token })).body.passwords).toHaveLength(1);
	});

	test("moves forward with every change and refuses changes based on an older revision", async () => {
		const token = await indexedAccount();

		const created = await api.request("POST", "/passwords", { token, body: { ...entry(), index: { data: sealed("two"), revision: 1 } } });
		expect(created.status).toBe(201);
		const id = created.body.id;

		const stale = await api.request("POST", "/passwords", { token, body: { ...entry(), index: { data: sealed("stale"), revision: 1 } } });
		api.expectFailure(stale, 409, "VAULT_INDEX_CHANGED");

		expect((await api.request("PUT", `/passwords/${id}`, { token, body: { ...entry(), index: { data: sealed("three"), revision: 2 } } })).status).toBe(200);
		expect(
			(
				await api.request("PATCH", "/passwords", {
					token,
					body: { passwords: [{ id, folder: otherEncryptedValue }], index: { data: sealed("four"), revision: 3 } },
				})
			).status,
		).toBe(204);
		expect(
			(await api.request("POST", "/passwords/import", { token, body: { passwords: [entry()], index: { data: sealed("five"), revision: 4 } } })).status,
		).toBe(201);
		expect((await api.request("DELETE", `/passwords/${id}`, { token, body: { index: { data: sealed("six"), revision: 5 } } })).status).toBe(204);
		expect((await api.request("DELETE", "/passwords", { token, body: { password: clientHash, index: { data: sealed("seven"), revision: 6 } } })).status).toBe(
			204,
		);

		const vault = (await api.request("GET", "/passwords", { token })).body;
		expect(vault).toEqual({ passwords: [], index: { data: sealed("seven"), revision: 7 } });
	});

	test("keeps the vault unchanged when the index is refused", async () => {
		const token = await indexedAccount();
		const id = (await api.request("POST", "/passwords", { token, body: { ...entry(), index: { data: sealed("two"), revision: 1 } } })).body.id;

		api.expectFailure(
			await api.request("PUT", `/passwords/${id}`, { token, body: { ...entry({ website: otherEncryptedValue }), index: { data: sealed("x"), revision: 1 } } }),
			409,
			"VAULT_INDEX_CHANGED",
		);
		api.expectFailure(
			await api.request("DELETE", `/passwords/${id}`, { token, body: { index: { data: sealed("x"), revision: 7 } } }),
			409,
			"VAULT_INDEX_CHANGED",
		);

		const vault = (await api.request("GET", "/passwords", { token })).body;
		expect(vault.passwords).toHaveLength(1);
		expect(vault.passwords[0].website).not.toBe(otherEncryptedValue);
		expect(vault.index).toEqual({ data: sealed("two"), revision: 2 });
	});

	test("lets clients without an index work until the account has one", async () => {
		const token = await api.signedInAccount();
		const id = (await api.request("POST", "/passwords", { token, body: entry() })).body.id;
		expect((await api.request("PUT", `/passwords/${id}`, { token, body: entry() })).status).toBe(200);

		await api.request("PUT", "/passwords/index", { token, body: { index: { data: sealed("first"), revision: 0 } } });

		api.expectFailure(await api.request("POST", "/passwords", { token, body: entry() }), 409, "CLIENT_UPDATE_REQUIRED");
		api.expectFailure(await api.request("PUT", `/passwords/${id}`, { token, body: entry() }), 409, "CLIENT_UPDATE_REQUIRED");
		api.expectFailure(await api.request("DELETE", `/passwords/${id}`, { token }), 409, "CLIENT_UPDATE_REQUIRED");
		api.expectFailure(await api.request("POST", "/passwords/import", { token, body: { passwords: [entry()] } }), 409, "CLIENT_UPDATE_REQUIRED");
		expect((await api.request("GET", "/passwords", { token })).body.passwords).toHaveLength(1);
	});

	test("tells legacy clients to update once the account has an index", async () => {
		const token = await indexedAccount();
		const legacyToken = await fixture.getToken("testuser", clientHash);

		const saved = await json(await fixture.apiRequest("savePassword", { username: "testuser", password: legacyToken, fields: encryptedFields() }));
		expect(saved.error).toBe(37);
		expect((await api.request("GET", "/passwords", { token })).body.passwords).toHaveLength(0);
	});

	test("stores the times clients send exactly, to the millisecond", async () => {
		const token = await indexedAccount();
		const times = { createdAt: "2024-01-02T03:04:05.678Z", updatedAt: "2025-06-07T08:09:10.111Z", passwordChangedAt: "2024-11-12T13:14:15.999Z" };

		const id = (await api.request("POST", "/passwords", { token, body: { ...entry(), ...times, index: { data: sealed("two"), revision: 1 } } })).body.id;
		expect((await api.request("GET", `/passwords/${id}`, { token })).body).toMatchObject(times);

		const edited = { ...times, updatedAt: "2026-01-01T00:00:00.001Z" };
		await api.request("PUT", `/passwords/${id}`, { token, body: { ...entry(), ...edited, index: { data: sealed("three"), revision: 2 } } });
		expect((await api.request("GET", `/passwords/${id}`, { token })).body).toMatchObject(edited);
	});

	test("refuses a malformed index", async () => {
		const token = await api.signedInAccount();
		for (const index of [
			{ data: "not base64!", revision: 0 },
			{ data: sealed("x"), revision: -1 },
			{ data: sealed("x"), revision: 1.5 },
			{ data: "", revision: 0 },
			"x",
		]) {
			const refused = api.expectFailure(await api.request("PUT", "/passwords/index", { token, body: { index } }), 422, "VALIDATION_FAILED");
			expect(refused.details.field).toStartWith("index");
		}
		api.expectFailure(await api.request("PUT", "/passwords/index", { token, body: { index: { data: sealed("x"), revision: 3 } } }), 409, "VAULT_INDEX_CHANGED");
	});

	test("is replaced together with the items on a master password change", async () => {
		const token = await indexedAccount();
		const id = (await api.request("POST", "/passwords", { token, body: { ...entry(), index: { data: sealed("two"), revision: 1 } } })).body.id;
		const newKdf = "$argon2id$v=19$m=131072,t=4,p=4$b3RoZXJzYWx0b3RoZXJzYQ";
		const change = { password: clientHash, newPassword: otherClientHash, kdf: newKdf, passwords: [{ id, ...entry({ website: otherEncryptedValue }) }] };

		api.expectFailure(await api.request("PUT", "/account/master-password", { token, body: change }), 409, "CLIENT_UPDATE_REQUIRED");
		api.expectFailure(
			await api.request("PUT", "/account/master-password", { token, body: { ...change, index: { data: sealed("new key"), revision: 1 } } }),
			409,
			"VAULT_INDEX_CHANGED",
		);

		const changed = await api.request("PUT", "/account/master-password", { token, body: { ...change, index: { data: sealed("new key"), revision: 2 } } });
		expect(changed.status).toBe(200);
		expect((await api.request("GET", "/passwords", { token: changed.body.token })).body.index).toEqual({ data: sealed("new key"), revision: 3 });
	});

	test("only belongs to its own account", async () => {
		await indexedAccount();
		const other = await api.signedInAccount("otheruser");
		expect((await api.request("GET", "/passwords", { token: other })).body.index).toBeNull();
		expect((await api.request("POST", "/passwords", { token: other, body: entry() })).status).toBe(201);
	});
});
