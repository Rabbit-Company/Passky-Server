import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { clientHash, createFixture, otherClientHash, type Fixture } from "./helpers.ts";
import { entry, kdf, v1Client } from "./support/v1.ts";

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;

beforeEach(async () => {
	fixture = await createFixture({ limiterEnabled: false });
	api = v1Client(fixture);
});

afterEach(async () => {
	await fixture.close();
});

const random = (bytes: number) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(bytes))));
const folderId = () => random(16).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

interface Person {
	username: string;
	token: string;
	signingKey: string;
}

async function person(username: string): Promise<Person> {
	const token = await api.signedInAccount(username);
	const signingKey = random(2624);
	const reply = await api.request("PUT", "/sharing/identity", {
		token,
		body: { password: clientHash, bundle: { version: 2, username, signingKey, encryptionKey: random(1216) }, signature: random(4691), secrets: random(200) },
	});
	expect(reply.status).toBe(201);

	return { username, token, signingKey };
}

function manifest(id: string, owner: Person, members: { person: Person; role: string }[], revision = 1, epoch = 1, previous: string | null = null) {
	return {
		manifest: {
			version: 2,
			folderId: id,
			revision,
			epoch,
			owner: owner.username,
			members: [
				{ username: owner.username, signingKey: owner.signingKey, role: "owner" },
				...members.map(({ person, role }) => ({ username: person.username, signingKey: person.signingKey, role })),
			],
			previous,
		},
		signature: random(4691),
	};
}

function grant(id: string, epoch: number, recipient: Person, sender: Person) {
	return { folderId: id, epoch, recipient: recipient.username, sender: sender.username, ciphertext: random(1120), key: random(60), signature: random(4691) };
}

function item(id: string, epoch: number, author: Person, uid = folderId(), revision = 1) {
	return { uid, folderId: id, epoch, revision, author: author.username, entry: entry(), signature: random(4691) };
}

async function folder(owner: Person, members: { person: Person; role: string }[]) {
	const id = folderId();
	const reply = await api.request("POST", "/sharing/folders", {
		token: owner.token,
		body: {
			manifest: manifest(id, owner, members),
			name: random(40),
			grants: [owner, ...members.map(({ person }) => person)].map((person) => grant(id, 1, person, owner)),
		},
	});
	expect(reply.status).toBe(201);

	return id;
}

describe("sharing identities", () => {
	test("need the master password and can be set up once", async () => {
		const token = await api.signedInAccount("anauser");
		const body = {
			bundle: { version: 2, username: "anauser", signingKey: random(2624), encryptionKey: random(1216) },
			signature: random(4691),
			secrets: random(200),
		};

		api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body }), 422, "VALIDATION_FAILED");
		api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body: { ...body, password: otherClientHash } }), 403, "INVALID_PASSWORD");
		expect((await api.request("PUT", "/sharing/identity", { token, body: { ...body, password: clientHash } })).status).toBe(201);
		api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body: { ...body, password: clientHash } }), 409, "IDENTITY_EXISTS");
	});

	test("refuse another username and wrong key sizes", async () => {
		const token = await api.signedInAccount("anauser");
		const valid = {
			password: clientHash,
			bundle: { version: 2, username: "anauser", signingKey: random(2624), encryptionKey: random(1216) },
			signature: random(4691),
			secrets: random(200),
		};

		for (const bundle of [
			{ ...valid.bundle, username: "bobuser" },
			{ ...valid.bundle, signingKey: random(2625) },
			{ ...valid.bundle, encryptionKey: random(1184) },
			{ ...valid.bundle, version: 1 },
		]) {
			api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body: { ...valid, bundle } }), 422, "VALIDATION_FAILED");
		}
		api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body: { ...valid, signature: random(4690) } }), 422, "VALIDATION_FAILED");
	});

	test("refuse Ed25519-only keys and signatures from sharing version 1", async () => {
		const token = await api.signedInAccount("anauser");
		const legacy = { version: 2, username: "anauser", signingKey: random(32), encryptionKey: random(1216) };
		const body = { password: clientHash, bundle: legacy, signature: random(4691), secrets: random(200) };

		api.expectFailure(await api.request("PUT", "/sharing/identity", { token, body }), 422, "VALIDATION_FAILED");
		api.expectFailure(
			await api.request("PUT", "/sharing/identity", { token, body: { ...body, bundle: { ...legacy, signingKey: random(2624) }, signature: random(64) } }),
			422,
			"VALIDATION_FAILED",
		);
	});

	test("remove sharing version 1 data when the server starts, and keep version 2", async () => {
		const ana = await person("anauser");
		const sharing = fixture.database.sharing;
		const legacyFolder = "l".repeat(22);
		const now = Date.now();

		await sharing.createIdentity(
			"olduser",
			JSON.stringify({ version: 1, username: "olduser", signingKey: random(32), encryptionKey: random(1216) }),
			random(64),
			"secrets",
		);
		await sharing.createFolder(
			{
				folderId: legacyFolder,
				owner: "olduser",
				manifest: JSON.stringify({ manifest: { version: 1 }, signature: random(64) }),
				revision: 1,
				epoch: 1,
				name: "name",
				createdAt: now,
				updatedAt: now,
			},
			[
				{ username: "olduser", role: "owner", grant: "grant" },
				{ username: "anauser", role: "viewer", grant: "grant" },
			],
		);
		expect(await sharing.insertItem(legacyFolder, 1, { uid: "i".repeat(22), item: "item", author: "olduser" })).toBe(true);
		expect(await sharing.items(legacyFolder)).toHaveLength(1);

		await sharing.removeLegacy();

		expect(await sharing.identity("olduser")).toBeNull();
		expect(await sharing.folder(legacyFolder)).toBeNull();
		expect(await sharing.member(legacyFolder, "anauser")).toBeNull();
		expect(await sharing.items(legacyFolder)).toEqual([]);
		expect(JSON.parse((await sharing.identity("anauser"))!.bundle)).toMatchObject({ version: 2, signingKey: ana.signingKey });
	});

	test("give your own secrets only to you and the public part to others", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");

		expect((await api.request("GET", "/sharing/identity", { token: ana.token })).body.secrets).toBeString();
		const contact = await api.request("GET", "/sharing/identities/anauser", { token: bob.token });
		expect(contact.body.bundle.signingKey).toBe(ana.signingKey);
		expect(contact.body.secrets).toBeUndefined();
		expect(contact.body.state).toBeUndefined();
		api.expectFailure(await api.request("GET", "/sharing/identities/nobodyuser", { token: bob.token }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("GET", "/sharing/identities/anauser"), 401, "UNAUTHORIZED");
	});

	test("keep the sharing state only when its revision grows", async () => {
		const ana = await person("anauser");
		const save = (revision: number) => api.request("PUT", "/sharing/state", { token: ana.token, body: { state: random(100), revision } });

		expect((await save(1)).status).toBe(204);
		expect((await save(2)).status).toBe(204);
		api.expectFailure(await save(2), 409, "STATE_CHANGED");
		api.expectFailure(await save(1), 409, "STATE_CHANGED");
		expect((await api.request("GET", "/sharing/identity", { token: ana.token })).body.stateRevision).toBe(2);
	});
});

describe("shared folders", () => {
	test("are created by their owner for members whose current key is listed", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const id = folderId();
		const create = (body: Record<string, unknown>) => api.request("POST", "/sharing/folders", { token: ana.token, body: { name: random(40), ...body } });
		const grants = [grant(id, 1, ana, ana), grant(id, 1, bob, ana)];

		api.expectFailure(await create({ manifest: manifest(id, bob, [{ person: ana, role: "editor" }]), grants }), 422, "VALIDATION_FAILED");
		api.expectFailure(
			await create({ manifest: manifest(id, ana, [{ person: { ...bob, signingKey: random(2624) }, role: "editor" }]), grants }),
			422,
			"VALIDATION_FAILED",
		);
		api.expectFailure(await create({ manifest: manifest(id, ana, [{ person: bob, role: "editor" }]), grants: grants.slice(0, 1) }), 422, "VALIDATION_FAILED");
		api.expectFailure(await create({ manifest: manifest(id, ana, [{ person: bob, role: "admin" }]), grants }), 422, "VALIDATION_FAILED");
		expect((await create({ manifest: manifest(id, ana, [{ person: bob, role: "editor" }]), grants })).status).toBe(201);
		api.expectFailure(await create({ manifest: manifest(id, ana, [{ person: bob, role: "editor" }]), grants }), 409, "FOLDER_EXISTS");
	});

	test("are visible to members only, with their own grant", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const eve = await person("eveuser");
		const id = await folder(ana, [{ person: bob, role: "viewer" }]);

		const bobs = await api.request("GET", "/sharing/folders", { token: bob.token });
		expect(bobs.body.folders).toHaveLength(1);
		expect(bobs.body.folders[0]).toMatchObject({ folderId: id, owner: "anauser", role: "viewer", accepted: false });
		expect(bobs.body.folders[0].grant.recipient).toBe("bobuser");

		expect((await api.request("GET", "/sharing/folders", { token: eve.token })).body.folders).toEqual([]);
		api.expectFailure(await api.request("GET", `/sharing/folders/${id}`, { token: eve.token }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("DELETE", `/sharing/folders/${id}`, { token: eve.token }), 404, "NOT_FOUND");
	});

	test("only the owner changes members, one revision at a time, with a new key when someone leaves", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const carol = await person("caroluser");
		const id = await folder(ana, [{ person: bob, role: "editor" }]);
		const update = (token: string, body: Record<string, unknown>) => api.request("PUT", `/sharing/folders/${id}`, { token, body });

		api.expectFailure(await update(bob.token, { manifest: manifest(id, bob, [], 2, 1, random(32)), grants: [] }), 403, "NOT_ALLOWED");
		api.expectFailure(
			await update(ana.token, { manifest: manifest(id, ana, [{ person: bob, role: "editor" }], 3, 1, random(32)), grants: [] }),
			409,
			"FOLDER_CHANGED",
		);
		api.expectFailure(await update(ana.token, { manifest: manifest(id, ana, [], 2, 1, random(32)), grants: [] }), 422, "VALIDATION_FAILED");

		const added = await update(ana.token, {
			manifest: manifest(
				id,
				ana,
				[
					{ person: bob, role: "editor" },
					{ person: carol, role: "viewer" },
				],
				2,
				1,
				random(32),
			),
			grants: [grant(id, 1, carol, ana)],
		});
		expect(added.status).toBe(200);
		expect((await api.request("GET", `/sharing/folders/${id}`, { token: carol.token })).body.role).toBe("viewer");

		const removed = await update(ana.token, {
			manifest: manifest(id, ana, [{ person: carol, role: "viewer" }], 3, 2, random(32)),
			grants: [grant(id, 2, ana, ana), grant(id, 2, carol, ana)],
			items: [],
		});
		expect(removed.status).toBe(200);
		api.expectFailure(await api.request("GET", `/sharing/folders/${id}`, { token: bob.token }), 404, "NOT_FOUND");
		expect((await api.request("GET", `/sharing/folders/${id}`, { token: carol.token })).body.grant.epoch).toBe(2);
	});

	test("a new key must come with every item encrypted again", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const id = await folder(ana, [{ person: bob, role: "editor" }]);
		const first = item(id, 1, ana);
		expect((await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: first } })).status).toBe(201);
		const rotate = (items: unknown[]) =>
			api.request("PUT", `/sharing/folders/${id}`, {
				token: ana.token,
				body: {
					manifest: manifest(id, ana, [{ person: bob, role: "editor" }], 2, 2, random(32)),
					grants: [grant(id, 2, ana, ana), grant(id, 2, bob, ana)],
					items,
				},
			});

		api.expectFailure(await rotate([]), 409, "FOLDER_CHANGED");
		api.expectFailure(await rotate([item(id, 1, ana, first.uid, 2)]), 422, "VALIDATION_FAILED");
		api.expectFailure(await rotate([item(id, 2, ana, first.uid, 1)]), 409, "FOLDER_CHANGED");
		expect((await rotate([item(id, 2, ana, first.uid, 2)])).status).toBe(200);

		const items = (await api.request("GET", `/sharing/folders/${id}`, { token: bob.token })).body.items;
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ uid: first.uid, epoch: 2, revision: 2 });
	});

	test("can be left by members but not by the owner, and deleted by the owner only", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const id = await folder(ana, [{ person: bob, role: "editor" }]);

		api.expectFailure(await api.request("DELETE", `/sharing/folders/${id}/membership`, { token: ana.token }), 409, "OWNER_CANNOT_LEAVE");
		api.expectFailure(await api.request("DELETE", `/sharing/folders/${id}`, { token: bob.token }), 403, "NOT_ALLOWED");
		expect((await api.request("DELETE", `/sharing/folders/${id}/membership`, { token: bob.token })).status).toBe(204);
		api.expectFailure(await api.request("GET", `/sharing/folders/${id}`, { token: bob.token }), 404, "NOT_FOUND");
		expect((await api.request("DELETE", `/sharing/folders/${id}`, { token: ana.token })).status).toBe(204);
		api.expectFailure(await api.request("GET", `/sharing/folders/${id}`, { token: ana.token }), 404, "NOT_FOUND");
	});
});

describe("shared items", () => {
	test("are written by accepted editors and owners only", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const carol = await person("caroluser");
		const eve = await person("eveuser");
		const id = await folder(ana, [
			{ person: bob, role: "editor" },
			{ person: carol, role: "viewer" },
		]);
		const add = (author: Person) => api.request("POST", `/sharing/folders/${id}/items`, { token: author.token, body: { item: item(id, 1, author) } });

		api.expectFailure(await add(bob), 403, "NOT_ALLOWED");
		expect((await api.request("POST", `/sharing/folders/${id}/accept`, { token: bob.token })).status).toBe(204);
		expect((await add(bob)).status).toBe(201);
		await api.request("POST", `/sharing/folders/${id}/accept`, { token: carol.token });
		api.expectFailure(await add(carol), 403, "NOT_ALLOWED");
		api.expectFailure(await add(eve), 404, "NOT_FOUND");
		expect((await add(ana)).status).toBe(201);
	});

	test("must name their real author and folder", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const id = await folder(ana, [{ person: bob, role: "editor" }]);
		const other = await folder(ana, []);

		api.expectFailure(
			await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: item(id, 1, bob) } }),
			422,
			"VALIDATION_FAILED",
		);
		api.expectFailure(
			await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: item(other, 1, ana) } }),
			422,
			"VALIDATION_FAILED",
		);
		api.expectFailure(await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: item(id, 2, ana) } }), 409, "FOLDER_CHANGED");
	});

	test("change one revision at a time", async () => {
		const ana = await person("anauser");
		const id = await folder(ana, []);
		const first = item(id, 1, ana);
		await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: first } });
		const update = (revision: number) =>
			api.request("PUT", `/sharing/folders/${id}/items/${first.uid}`, { token: ana.token, body: { item: item(id, 1, ana, first.uid, revision) } });

		api.expectFailure(await api.request("POST", `/sharing/folders/${id}/items`, { token: ana.token, body: { item: first } }), 409, "FOLDER_CHANGED");
		api.expectFailure(await update(3), 409, "ITEM_CHANGED");
		expect((await update(2)).status).toBe(200);
		api.expectFailure(await update(2), 409, "ITEM_CHANGED");
		api.expectFailure(
			await api.request("PUT", `/sharing/folders/${id}/items/${folderId()}`, { token: ana.token, body: { item: item(id, 1, ana, folderId(), 2) } }),
			422,
			"VALIDATION_FAILED",
		);
		expect((await api.request("DELETE", `/sharing/folders/${id}/items/${first.uid}`, { token: ana.token })).status).toBe(204);
		api.expectFailure(await api.request("DELETE", `/sharing/folders/${id}/items/${first.uid}`, { token: ana.token }), 404, "NOT_FOUND");
	});

	test("count toward the folder owner's item limit", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const id = await folder(ana, [{ person: bob, role: "editor" }]);
		await api.request("POST", `/sharing/folders/${id}/accept`, { token: bob.token });
		await fixture.database.adminUpdateAccount("anauser", null, 2, false, false);

		expect((await api.request("POST", "/passwords", { token: ana.token, body: entry() })).status).toBe(201);
		expect((await api.request("POST", `/sharing/folders/${id}/items`, { token: bob.token, body: { item: item(id, 1, bob) } })).status).toBe(201);
		api.expectFailure(
			await api.request("POST", `/sharing/folders/${id}/items`, { token: bob.token, body: { item: item(id, 1, bob) } }),
			403,
			"PASSWORD_LIMIT_REACHED",
		);
		api.expectFailure(await api.request("POST", "/passwords", { token: ana.token, body: entry() }), 403, "PASSWORD_LIMIT_REACHED");
	});
});

describe("accounts with sharing", () => {
	test("must send the sharing secrets when the master password changes", async () => {
		const ana = await person("anauser");
		const change = (extra: Record<string, unknown>) =>
			api.request("PUT", "/account/master-password", {
				token: ana.token,
				body: { password: clientHash, newPassword: otherClientHash, kdf, passwords: [], ...extra },
			});

		api.expectFailure(await change({}), 409, "SHARING_NOT_SENT");
		const secrets = random(220);
		const changed = await change({ sharing: { secrets } });
		expect(changed.status).toBe(200);
		expect((await api.request("GET", "/sharing/identity", { token: changed.body.token })).body.secrets).toBe(secrets);
	});

	test("take their folders, memberships and identity with them when deleted", async () => {
		const ana = await person("anauser");
		const bob = await person("bobuser");
		const owned = await folder(ana, [{ person: bob, role: "editor" }]);
		const joined = await folder(bob, [{ person: ana, role: "viewer" }]);

		expect((await api.request("DELETE", "/account", { token: ana.token, body: { password: clientHash } })).status).toBe(204);
		api.expectFailure(await api.request("GET", `/sharing/folders/${owned}`, { token: bob.token }), 404, "NOT_FOUND");
		expect(
			(await api.request("GET", `/sharing/folders/${joined}`, { token: bob.token })).body.members.map((member: { username: string }) => member.username),
		).toEqual(["bobuser"]);
		api.expectFailure(await api.request("GET", "/sharing/identities/anauser", { token: bob.token }), 404, "NOT_FOUND");
	});
});
