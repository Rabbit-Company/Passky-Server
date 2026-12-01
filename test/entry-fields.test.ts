import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { clientHash, createFixture, encryptedFields, encryptedValue, expectError, otherEncryptedValue, type Fixture } from "./helpers.ts";

const folder = "f".repeat(60);
const favorite = "s".repeat(56);
const otp = "o".repeat(300);
const kdf = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXJhbmRvbXNhbHQxMg";

let fixture: Fixture;
let token: string;

beforeEach(async () => {
	fixture = await createFixture();
	token = await fixture.createAuthenticatedAccount();
});

afterEach(async () => {
	await fixture.close();
});

const auth = () => ({ username: "testuser", password: token });

async function stored() {
	const body = await expectError(fixture.apiRequest("getPasswords", auth()), 0);

	return body.passwords as Array<Record<string, unknown>>;
}

describe("folder, favorite and one time password fields", () => {
	test("are saved and returned", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder, favorite, otp }) }), 0);

		expect((await stored())[0]).toMatchObject({ folder, favorite, otp });
	});

	test("are empty for entries saved without them", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields() }), 0);

		expect((await stored())[0]).toMatchObject({ folder: "", favorite: "", otp: "" });
	});

	test("stay untouched when an older client edits the entry", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder, favorite, otp }) }), 0);
		const id = String((await stored())[0]!.id);

		await expectError(fixture.apiRequest("editPassword", { ...auth(), fields: { password_id: id, ...encryptedFields({ website: otherEncryptedValue }) } }), 0);

		expect((await stored())[0]).toMatchObject({ website: otherEncryptedValue, folder, favorite, otp });
	});

	test("change or clear when an edit includes them", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder, favorite, otp }) }), 0);
		const id = String((await stored())[0]!.id);

		await expectError(
			fixture.apiRequest("editPassword", {
				...auth(),
				fields: { password_id: id, ...encryptedFields({ folder: otherEncryptedValue, favorite: "", otp: "" }) },
			}),
			0,
		);

		expect((await stored())[0]).toMatchObject({ folder: otherEncryptedValue, favorite: "", otp: "" });
	});

	test.each([
		["folder", "short", 304],
		["folder", "f".repeat(256), 304],
		["folder", `${encryptedValue} x`, 304],
		["favorite", "short", 305],
		["favorite", "s".repeat(256), 305],
		["otp", "short", 306],
		["otp", "o".repeat(1025), 306],
	])("rejects an invalid %s", async (field, value, error) => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ [field]: value }) }), error);
		expect(await fixture.database.userPasswordCount("testuser")).toBe(0);
	});

	test("accept the largest allowed values", async () => {
		await expectError(
			fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder: "f".repeat(255), favorite: "s".repeat(255), otp: "o".repeat(1024) }) }),
			0,
		);
	});

	test("are imported when present and counted as errors when invalid", async () => {
		const rawBody = JSON.stringify([encryptedFields({ folder, favorite, otp }), encryptedFields(), encryptedFields({ otp: "short" })]);
		const body = await expectError(fixture.apiRequest("importPasswords", { ...auth(), rawBody }), 0);

		expect(body).toMatchObject({ import_success: 2, import_error: 1 });
		expect((await stored()).map((entry) => entry.folder)).toEqual([folder, ""]);
	});
});

describe("item type and content on the legacy API", () => {
	const kind = "k".repeat(60);
	const data = "d".repeat(500);

	test("are saved, imported and returned", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ kind, data }) }), 0);
		const rawBody = JSON.stringify([encryptedFields({ kind: otherEncryptedValue, data })]);
		await expectError(fixture.apiRequest("importPasswords", { ...auth(), rawBody }), 0);

		expect((await stored()).map((entry) => [entry.kind, entry.data])).toEqual([
			[kind, data],
			[otherEncryptedValue, data],
		]);
	});

	test("stay untouched when an older client edits the entry and change when an edit includes them", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ kind, data }) }), 0);
		const id = String((await stored())[0]!.id);

		await expectError(fixture.apiRequest("editPassword", { ...auth(), fields: { password_id: id, ...encryptedFields({ website: otherEncryptedValue }) } }), 0);
		expect((await stored())[0]).toMatchObject({ website: otherEncryptedValue, kind, data });

		await expectError(fixture.apiRequest("editPassword", { ...auth(), fields: { password_id: id, ...encryptedFields({ kind: otherEncryptedValue }) } }), 0);
		expect((await stored())[0]).toMatchObject({ kind: otherEncryptedValue, data });
	});

	test.each([
		["kind", "short", 307],
		["kind", "k".repeat(256), 307],
		["data", "short", 308],
		["data", "d".repeat(70_001), 308],
	])("rejects an invalid %s", async (field, value, error) => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ [field]: value }) }), error);
		expect(await fixture.database.userPasswordCount("testuser")).toBe(0);
	});

	test("let a master password change keep SSH and PGP keys when it sends them", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ kind, data }) }), 0);
		const id = Number((await stored())[0]!.id);
		const change = (entry: Record<string, unknown>) =>
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: { otp: "", new_password: "c".repeat(128), kdf, passwords: JSON.stringify([entry]) },
			});

		await expectError(change({ id, ...encryptedFields(), folder: "", favorite: "", otp: "" }), 36);
		await expectError(change({ id, ...encryptedFields(), folder: "", favorite: "", otp: "", kind: otherEncryptedValue, data }), 0);
		expect(await fixture.database.getPasswords("testuser")).toMatchObject([{ kind: otherEncryptedValue, data }]);
	});
});

describe("changing the master password with the new fields", () => {
	test("requires every field so nothing keeps the old key", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder, favorite, otp }) }), 0);
		const id = Number((await stored())[0]!.id);
		const withoutFolder = [{ id, ...encryptedFields({ website: otherEncryptedValue }), favorite, otp }];

		await expectError(
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: { otp: "", new_password: "c".repeat(128), kdf, passwords: JSON.stringify(withoutFolder) },
			}),
			14,
		);
		expect(await fixture.database.getPasswords("testuser")).toMatchObject([{ website: encryptedValue, folder }]);
	});

	test("replaces every field", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields({ folder, favorite, otp }) }), 0);
		const id = Number((await stored())[0]!.id);
		const replaced = [{ id, ...encryptedFields({ website: otherEncryptedValue }), folder: otherEncryptedValue, favorite: "", otp: "" }];

		await expectError(
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: { otp: "", new_password: "c".repeat(128), kdf, passwords: JSON.stringify(replaced) },
			}),
			0,
		);
		expect(await fixture.database.getPasswords("testuser")).toMatchObject([
			{ website: otherEncryptedValue, folder: otherEncryptedValue, favorite: "", otp: "" },
		]);
	});

	test("rejects an invalid new field", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields() }), 0);
		const id = Number((await stored())[0]!.id);

		await expectError(
			fixture.apiRequest("changeMasterPassword", {
				username: "testuser",
				password: clientHash,
				fields: {
					otp: "",
					new_password: "c".repeat(128),
					kdf,
					passwords: JSON.stringify([{ id, ...encryptedFields(), folder: "short", favorite: "", otp: "" }]),
				},
			}),
			304,
		);
	});
});

describe("database upgrade", () => {
	test("adds the columns to an existing table and keeps every row", async () => {
		await expectError(fixture.apiRequest("savePassword", { ...auth(), fields: encryptedFields() }), 0);

		const client = fixture.database["client"];
		for (const column of ["folder", "favorite", "otp"]) await client.unsafe(`ALTER TABLE passwords DROP COLUMN ${column}`);
		await fixture.database.initialize();

		expect(await fixture.database.getPasswords("testuser")).toMatchObject([{ website: encryptedValue, folder: "", favorite: "", otp: "" }]);
	});
});
