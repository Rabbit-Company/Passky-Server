import type { Context } from "@rabbit-company/web";

import type { FolderRow, ItemRow, MemberChange, MemberRow, Role } from "../sharing-store.ts";
import { isUsernameValid } from "../security.ts";
import type { UserRow } from "../types.ts";
import { clientIp, signedIn, type Api } from "./context.ts";
import { confirmPassword } from "./credentials.ts";
import { entry, items } from "./fields.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";

const FOLDER_ID = /^[A-Za-z0-9_-]{22}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_FOLDERS = 100;
const MAX_MEMBERS = 100;
const MAX_ITEMS = 100_000;
const roles = new Set<Role>(["owner", "editor", "viewer"]);

/** Sharing version 2: Ed25519 and ML-DSA-87 public keys and signatures, one after the other. */
const SIGNING_KEY_BYTES = 32 + 2592;
const ENCRYPTION_KEY_BYTES = 1216;
const SIGNATURE_BYTES = 64 + 4627;
const CIPHERTEXT_BYTES = 1120;

function base64Of(bytes: number): (value: string) => boolean {
	const length = Math.ceil(bytes / 3) * 4;
	return (value) => value.length === length && BASE64.test(value) && atob(value).length === bytes;
}

function notFound(): ApiError {
	return new ApiError(404, "NOT_FOUND", "This shared folder does not exist.");
}

function notAllowed(message: string): ApiError {
	return new ApiError(403, "NOT_ALLOWED", message);
}

interface SignedManifest {
	manifest: {
		version: 2;
		folderId: string;
		revision: number;
		epoch: number;
		owner: string;
		members: { username: string; signingKey: string; role: Role }[];
		previous: string | null;
	};
	signature: string;
}

interface Grant {
	folderId: string;
	epoch: number;
	recipient: string;
	sender: string;
	ciphertext: string;
	key: string;
	signature: string;
}

function readManifest(value: Record<string, unknown>, prefix: string): SignedManifest {
	const signed = new Input(value, prefix);
	const manifestValue = signed.object("manifest");
	const signature = signed.string("signature", base64Of(SIGNATURE_BYTES), "signature must be an Ed25519 + ML-DSA-87 signature.");
	const manifest = new Input(manifestValue, `${prefix}manifest.`);

	if (manifestValue.version !== 2) throw invalid(`${prefix}manifest.version`, "version must be 2.");
	const folderId = manifest.string("folderId", (text) => FOLDER_ID.test(text), "folderId must be 22 base64url characters.");
	const revision = manifestValue.revision;
	const epoch = manifestValue.epoch;
	if (!Number.isSafeInteger(revision) || (revision as number) < 1) throw invalid(`${prefix}manifest.revision`, "revision must be a positive whole number.");
	if (!Number.isSafeInteger(epoch) || (epoch as number) < 1) throw invalid(`${prefix}manifest.epoch`, "epoch must be a positive whole number.");
	const owner = manifest.string("owner", isUsernameValid, "owner must be a username.");
	const previous = manifestValue.previous === null ? null : manifest.string("previous", base64Of(32), "previous must be the hash of the previous member list.");

	const memberValues = items(manifest, "members", MAX_MEMBERS);
	const names = new Set<string>();
	const members = memberValues.map((memberValue, index) => {
		const member = new Input(memberValue, `${prefix}manifest.members[${index}].`);
		const username = member.string("username", (text) => isUsernameValid(text) && text === text.toLowerCase(), "username must be a lower case username.");
		const signingKey = member.string("signingKey", base64Of(SIGNING_KEY_BYTES), "signingKey must be an Ed25519 + ML-DSA-87 public key.");
		const role = member.string("role", (text) => roles.has(text as Role), "role must be owner, editor or viewer.") as Role;
		if (names.has(username)) throw invalid(`${prefix}manifest.members[${index}].username`, "Every member can be listed only once.");
		names.add(username);
		return { username, signingKey, role };
	});

	const owners = members.filter((member) => member.role === "owner");
	if (owners.length !== 1 || owners[0]!.username !== owner)
		throw invalid(`${prefix}manifest.members`, "The list must name the owner exactly once, with the owner role.");

	return { manifest: { version: 2, folderId, revision: revision as number, epoch: epoch as number, owner, members, previous }, signature };
}

function readGrants(input: Input, folderId: string, epoch: number, sender: string): Grant[] {
	return items(input, "grants", MAX_MEMBERS).map((value, index) => {
		const grant = new Input(value, `grants[${index}].`);
		if (value.folderId !== folderId) throw invalid(`grants[${index}].folderId`, "folderId must match the folder.");
		if (value.epoch !== epoch) throw invalid(`grants[${index}].epoch`, "epoch must match the member list.");
		if (value.sender !== sender) throw invalid(`grants[${index}].sender`, "sender must be you.");

		return {
			folderId,
			epoch,
			recipient: grant.string("recipient", isUsernameValid, "recipient must be a username."),
			sender,
			ciphertext: grant.string("ciphertext", base64Of(CIPHERTEXT_BYTES), "ciphertext must be an X-Wing ciphertext."),
			key: grant.string("key", (text) => text.length > 0 && text.length <= 256 && BASE64.test(text), "key must be the encrypted folder key."),
			signature: grant.string("signature", base64Of(SIGNATURE_BYTES), "signature must be an Ed25519 + ML-DSA-87 signature."),
		};
	});
}

function readName(input: Input): string {
	return input.string("name", (text) => text.length > 0 && text.length <= 1_024 && BASE64.test(text), "name must be the encrypted folder name.");
}

function readItem(value: Record<string, unknown>, prefix: string, folder: FolderRow, author: string) {
	const item = new Input(value, prefix);
	const uid = item.string("uid", (text) => FOLDER_ID.test(text), "uid must be 22 base64url characters.");
	if (value.folderId !== folder.folderId) throw invalid(`${prefix}folderId`, "folderId must match the folder.");
	if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) throw invalid(`${prefix}revision`, "revision must be a positive whole number.");
	if (!Number.isSafeInteger(value.epoch) || (value.epoch as number) < 1) throw invalid(`${prefix}epoch`, "epoch must be a positive whole number.");
	if (value.author !== author) throw invalid(`${prefix}author`, "author must be you.");
	const signature = item.string("signature", base64Of(SIGNATURE_BYTES), "signature must be an Ed25519 + ML-DSA-87 signature.");
	const fields = entry(item.object("entry"), `${prefix}entry.`);

	const normalized = { uid, folderId: folder.folderId, epoch: value.epoch as number, revision: value.revision as number, author, entry: fields, signature };
	return { uid, epoch: normalized.epoch, revision: normalized.revision, author, item: JSON.stringify(normalized) };
}

async function checkMembers(api: Api, signed: SignedManifest): Promise<void> {
	for (const [index, member] of signed.manifest.members.entries()) {
		const identity = await api.database.sharing.identity(member.username);
		if (!identity) throw invalid(`manifest.members[${index}].username`, `${member.username} has not set up sharing.`);
		if (JSON.parse(identity.bundle).signingKey !== member.signingKey)
			throw invalid(`manifest.members[${index}].signingKey`, `The key of ${member.username} has changed. Verify the contact again.`);
	}
}

function grantsFor(grants: Grant[], usernames: string[]): Map<string, string> {
	const byRecipient = new Map(grants.map((grant) => [grant.recipient, JSON.stringify(grant)]));
	if (byRecipient.size !== grants.length) throw invalid("grants", "Every member can receive only one grant.");
	for (const recipient of byRecipient.keys()) if (!usernames.includes(recipient)) throw invalid("grants", `${recipient} is not a member.`);
	for (const username of usernames) if (!byRecipient.has(username)) throw invalid("grants", `A grant for ${username} is missing.`);

	return byRecipient;
}

async function membership(api: Api, user: UserRow, ctx: Context): Promise<{ folder: FolderRow; member: MemberRow }> {
	const folderId = ctx.params.id ?? "";
	if (!FOLDER_ID.test(folderId)) throw notFound();

	const member = await api.database.sharing.member(folderId, user.username);
	const folder = member ? await api.database.sharing.folder(folderId) : null;
	if (!member || !folder) throw notFound();

	return { folder, member };
}

function itemView(row: ItemRow) {
	return { ...JSON.parse(row.item), createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString() };
}

function folderView(folder: FolderRow, member: MemberRow) {
	return {
		folderId: folder.folderId,
		owner: folder.owner,
		manifest: JSON.parse(folder.manifest),
		name: folder.name,
		revision: folder.revision,
		epoch: folder.epoch,
		role: member.role,
		accepted: member.accepted,
		grant: member.grant === null ? null : JSON.parse(member.grant),
	};
}

async function requireIdentity(api: Api, user: UserRow): Promise<void> {
	if (!(await api.database.sharing.identity(user.username))) throw new ApiError(409, "SHARING_NOT_SET_UP", "Set up sharing first.");
}

async function ensureItemRoom(api: Api, owner: string, adding: number): Promise<void> {
	const user = await api.database.findUser(owner);
	const max = Number(user?.max_passwords ?? 0);
	if (max < 0) return;

	const used = (await api.database.userPasswordCount(owner)) + (await api.database.sharing.ownedItemCount(owner));
	if (used + adding > max) throw new ApiError(403, "PASSWORD_LIMIT_REACHED", `The folder owner can store at most ${max} items.`, { max });
}

export async function getIdentity(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const identity = await api.database.sharing.identity(user.username);
	if (!identity) throw new ApiError(404, "NOT_FOUND", "Sharing is not set up yet.");

	return respond(200, {
		bundle: JSON.parse(identity.bundle),
		signature: identity.signature,
		secrets: identity.secrets,
		state: identity.state,
		stateRevision: identity.stateRevision,
	});
}

export async function createIdentity(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));
	await confirmPassword(api, user, input);

	if (!user.kdf) throw new ApiError(409, "UPGRADE_REQUIRED", "Upgrade the account security before sharing.");
	const bundleValue = input.object("bundle");
	const bundle = new Input(bundleValue, "bundle.");
	if (bundleValue.version !== 2) throw invalid("bundle.version", "version must be 2.");
	if (bundleValue.username !== user.username) throw invalid("bundle.username", "username must be your username.");
	const signingKey = bundle.string("signingKey", base64Of(SIGNING_KEY_BYTES), "signingKey must be an Ed25519 + ML-DSA-87 public key.");
	const encryptionKey = bundle.string("encryptionKey", base64Of(ENCRYPTION_KEY_BYTES), "encryptionKey must be an X-Wing public key.");
	const signature = input.string("signature", base64Of(SIGNATURE_BYTES), "signature must be an Ed25519 + ML-DSA-87 signature.");
	const secrets = input.string("secrets", (text) => text.length > 0 && text.length <= 8_192 && BASE64.test(text), "secrets must be the encrypted secret keys.");

	const stored = JSON.stringify({ version: 2, username: user.username, signingKey, encryptionKey });
	if (!(await api.database.sharing.createIdentity(user.username, stored, signature, secrets)))
		throw new ApiError(409, "IDENTITY_EXISTS", "Sharing is already set up for this account.");

	return respond(201, { bundle: JSON.parse(stored), signature });
}

export async function deleteIdentity(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	await api.database.sharing.deleteIdentity(user.username);

	return respond(204);
}

export async function saveState(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await requireIdentity(api, user);
	const body = await readBody(ctx);
	const state = new Input(body).string(
		"state",
		(text) => text.length > 0 && text.length <= 1_048_576 && BASE64.test(text),
		"state must be the encrypted sharing state.",
	);
	const revision = body.revision;
	if (!Number.isSafeInteger(revision) || (revision as number) < 1) throw invalid("revision", "revision must be a positive whole number.");

	if (!(await api.database.sharing.saveState(user.username, state, revision as number)))
		throw new ApiError(409, "STATE_CHANGED", "Another device saved a newer sharing state. Load it and retry.");

	return respond(204);
}

export async function getContact(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("kdf", `ip:${clientIp(ctx)}`);
	await signedIn(ctx, api);

	const username = (ctx.params.username ?? "").toLowerCase();
	if (!isUsernameValid(username)) throw invalid("username", "username must be 6 to 30 letters, numbers, dots or underscores.");

	const identity = await api.database.sharing.identity(username);
	if (!identity) throw new ApiError(404, "NOT_FOUND", "This user has not set up sharing.");

	return respond(200, { bundle: JSON.parse(identity.bundle), signature: identity.signature });
}

export async function listFolders(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const folders = await api.database.sharing.foldersOf(user.username);

	return respond(200, { folders: folders.map(({ folder, membership }) => folderView(folder, membership)) });
}

export async function createFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await requireIdentity(api, user);
	api.limiter.check("sensitive", `user:${user.username}`);

	const input = new Input(await readBody(ctx));
	const signed = readManifest(input.object("manifest"), "manifest.");
	const { manifest } = signed;
	if (manifest.owner !== user.username) throw invalid("manifest.owner", "owner must be you.");
	if (manifest.revision !== 1 || manifest.epoch !== 1 || manifest.previous !== null)
		throw invalid("manifest", "A new folder starts at revision 1 and epoch 1 with no previous list.");
	if ((await api.database.sharing.ownedFolderCount(user.username)) >= MAX_FOLDERS)
		throw new ApiError(403, "FOLDER_LIMIT_REACHED", `You can own at most ${MAX_FOLDERS} shared folders.`);

	await checkMembers(api, signed);
	const name = readName(input);
	const grants = grantsFor(
		readGrants(input, manifest.folderId, 1, user.username),
		manifest.members.map((member) => member.username),
	);
	const now = Date.now();

	const created = await api.database.sharing.createFolder(
		{ folderId: manifest.folderId, owner: user.username, manifest: JSON.stringify(signed), revision: 1, epoch: 1, name, createdAt: now, updatedAt: now },
		manifest.members.map((member) => ({ username: member.username, role: member.role, grant: grants.get(member.username)! })),
	);
	if (!created) throw new ApiError(409, "FOLDER_EXISTS", "A folder with this id already exists.");

	const folder = (await api.database.sharing.folder(manifest.folderId))!;
	return respond(201, folderView(folder, (await api.database.sharing.member(manifest.folderId, user.username))!));
}

export async function getFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const { folder, member } = await membership(api, user, ctx);
	const members = await api.database.sharing.members(folder.folderId);
	const sharedItems = await api.database.sharing.items(folder.folderId);

	return respond(200, {
		...folderView(folder, member),
		members: members.map((row) => ({ username: row.username, role: row.role, accepted: row.accepted })),
		items: sharedItems.map(itemView),
	});
}

export async function updateFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const { folder } = await membership(api, user, ctx);
	if (folder.owner !== user.username) throw notAllowed("Only the folder owner can change members.");

	const input = new Input(await readBody(ctx));
	const signed = readManifest(input.object("manifest"), "manifest.");
	const { manifest } = signed;
	if (manifest.folderId !== folder.folderId || manifest.owner !== user.username)
		throw invalid("manifest", "The member list must be for this folder and owned by you.");
	if (manifest.revision !== folder.revision + 1) throw new ApiError(409, "FOLDER_CHANGED", "The folder changed on another device. Load it and retry.");
	if (manifest.previous === null) throw invalid("manifest.previous", "previous must be the hash of the current member list.");
	if (manifest.epoch !== folder.epoch && manifest.epoch !== folder.epoch + 1) throw invalid("manifest.epoch", "epoch can only stay or grow by one.");

	await checkMembers(api, signed);
	const rotated = manifest.epoch !== folder.epoch;
	const current = new Set((await api.database.sharing.members(folder.folderId)).map((member) => member.username));
	const usernames = manifest.members.map((member) => member.username);
	if (!rotated && [...current].some((username) => !usernames.includes(username))) throw invalid("manifest.epoch", "Removing a member needs a new folder key.");
	const needGrants = rotated ? usernames : usernames.filter((username) => !current.has(username));
	const grants = grantsFor(readGrants(input, folder.folderId, manifest.epoch, user.username), needGrants);

	let reencrypted: { uid: string; item: string; revision: number; author: string }[] | undefined;
	if (rotated) {
		const stored = new Map((await api.database.sharing.items(folder.folderId)).map((row) => [row.uid, row.revision]));
		reencrypted = items(input, "items", MAX_ITEMS).map((value, index) => {
			const item = readItem(value, `items[${index}].`, folder, user.username);
			if (item.epoch !== manifest.epoch) throw invalid(`items[${index}].epoch`, "epoch must be the new epoch.");
			if (stored.get(item.uid) !== item.revision - 1)
				throw new ApiError(409, "FOLDER_CHANGED", "An item changed on another device. Load the folder and retry.");
			return item;
		});
	} else if (input.has("items")) {
		throw invalid("items", "Items are only sent when the folder key changes.");
	}

	const members: MemberChange[] = manifest.members.map((member) => ({
		username: member.username,
		role: member.role,
		...(grants.has(member.username) ? { grant: grants.get(member.username)! } : {}),
	}));
	const updated = await api.database.sharing.updateFolder(folder.folderId, folder.revision, {
		manifest: JSON.stringify(signed),
		revision: manifest.revision,
		epoch: manifest.epoch,
		name: input.has("name") ? readName(input) : folder.name,
		members,
		...(reencrypted ? { items: reencrypted } : {}),
	});
	if (!updated) throw new ApiError(409, "FOLDER_CHANGED", "The folder changed on another device. Load it and retry.");

	const after = (await api.database.sharing.folder(folder.folderId))!;
	return respond(200, folderView(after, (await api.database.sharing.member(folder.folderId, user.username))!));
}

export async function deleteFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const { folder } = await membership(api, user, ctx);
	if (folder.owner !== user.username) throw notAllowed("Only the folder owner can delete the folder.");

	await api.database.sharing.deleteFolder(folder.folderId);
	return respond(204);
}

export async function acceptFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const { folder } = await membership(api, user, ctx);
	await api.database.sharing.accept(folder.folderId, user.username);

	return respond(204);
}

export async function leaveFolder(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const { folder } = await membership(api, user, ctx);
	if (folder.owner === user.username) throw new ApiError(409, "OWNER_CANNOT_LEAVE", "The owner can not leave. Delete the folder instead.");

	await api.database.sharing.leave(folder.folderId, user.username);
	return respond(204);
}

async function editor(api: Api, user: UserRow, ctx: Context): Promise<FolderRow> {
	const { folder, member } = await membership(api, user, ctx);
	if (member.role === "viewer") throw notAllowed("Viewers can not change items.");
	if (!member.accepted) throw notAllowed("Accept the folder before changing items.");

	return folder;
}

export async function createItem(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const folder = await editor(api, user, ctx);
	const item = readItem(new Input(await readBody(ctx)).object("item"), "item.", folder, user.username);
	if (item.revision !== 1) throw invalid("item.revision", "A new item starts at revision 1.");

	await ensureItemRoom(api, folder.owner, 1);
	if (!(await api.database.sharing.insertItem(folder.folderId, item.epoch, item)))
		throw new ApiError(409, "FOLDER_CHANGED", "The item exists already or the folder key changed. Load the folder and retry.");

	return respond(201, itemView((await api.database.sharing.item(folder.folderId, item.uid))!));
}

export async function updateItem(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const folder = await editor(api, user, ctx);
	const item = readItem(new Input(await readBody(ctx)).object("item"), "item.", folder, user.username);
	if (item.uid !== ctx.params.uid) throw invalid("item.uid", "uid must match the address.");
	if (item.revision < 2) throw invalid("item.revision", "A changed item has a revision above 1.");

	const result = await api.database.sharing.updateItem(folder.folderId, item.epoch, item);
	if (result === "missing") throw new ApiError(404, "NOT_FOUND", "This shared item does not exist.");
	if (result === "conflict") throw new ApiError(409, "ITEM_CHANGED", "The item changed on another device. Load the folder and retry.");

	return respond(200, itemView((await api.database.sharing.item(folder.folderId, item.uid))!));
}

export async function deleteItem(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const folder = await editor(api, user, ctx);
	if (!(await api.database.sharing.deleteItem(folder.folderId, ctx.params.uid ?? ""))) throw new ApiError(404, "NOT_FOUND", "This shared item does not exist.");

	return respond(204);
}
