import type { Context } from "@rabbit-company/web";

import { VaultIndexChangedError, VaultIndexRequiredError } from "../database.ts";
import type { UserRow } from "../types.ts";
import { authenticatedSession, signedIn, type Api } from "./context.ts";
import { confirmPassword } from "./credentials.ts";
import { entry, entryChanges, importedTimes, items, passwordId, vaultIndex } from "./fields.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";
import { entryView } from "./views.ts";

const MAX_BATCH = 100_000;

function notFound(): ApiError {
	return new ApiError(404, "NOT_FOUND", "This password does not exist.");
}

/** Runs a change to the vault and turns a refused vault index into the answer clients expect. */
export async function indexed<T>(work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (error) {
		if (error instanceof VaultIndexChangedError)
			throw new ApiError(409, "VAULT_INDEX_CHANGED", "The vault changed on another device. Load it again and retry.");
		if (error instanceof VaultIndexRequiredError)
			throw new ApiError(409, "CLIENT_UPDATE_REQUIRED", "This vault is protected by a newer Passky app. Update Passky to save changes.");
		throw error;
	}
}

/** A request body that may be missing, as for deletes from clients that send none. */
async function optionalBody(ctx: Context): Promise<Record<string, unknown>> {
	if (!ctx.req.headers.get("content-type")) return {};
	return readBody(ctx);
}

async function ensureRoom(api: Api, user: UserRow, adding: number): Promise<void> {
	const max = Number(user.max_passwords);
	if (max < 0) return;

	if ((await api.database.userPasswordCount(user.username)) + (await api.database.sharing.ownedItemCount(user.username)) + adding > max) {
		throw new ApiError(403, "PASSWORD_LIMIT_REACHED", `This account can store at most ${max} passwords.`, { max });
	}
}

async function owned(api: Api, user: UserRow, ctx: Context) {
	const id = passwordId(ctx.params.id);
	const row = id === null ? null : await api.database.getPassword(user.username, id);
	if (!row) throw notFound();

	return row;
}

export async function listPasswords(ctx: Context, api: Api): Promise<Response> {
	const sinceText = new URL(ctx.req.url).searchParams.get("since");
	let owner: string;
	if (sinceText !== null) {
		if (!/^(0|[1-9][0-9]*)$/.test(sinceText) || !Number.isSafeInteger(Number(sinceText)))
			throw invalid("since", "Revision must be a nonnegative whole number.");
		const session = await authenticatedSession(ctx, api);
		owner = session.username;
		const revision = await api.database.getVaultRevision(session.username);
		if (revision > 0 && revision === Number(sinceText)) return respond(200, { unchanged: true, revision });
		if (new URL(ctx.req.url).searchParams.get("check") === "1") return respond(200, { unchanged: false, revision });
	} else {
		owner = (await signedIn(ctx, api)).user.username;
	}
	const vault = await api.database.getVault(owner);

	return respond(200, { passwords: vault.passwords.map(entryView), index: vault.index });
}

export async function saveIndex(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const index = vaultIndex(new Input(await readBody(ctx)), true)!;

	await indexed(api.database.saveVaultIndex(user.username, index));

	return respond(200, { revision: index.revision + 1 });
}

export async function createPassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const body = await readBody(ctx);
	const values = entry(body);
	const times = importedTimes(body);
	const index = vaultIndex(new Input(body));

	await ensureRoom(api, user, 1);
	const id = await indexed(api.database.insertPassword(user.username, { ...values, times }, index));

	return respond(201, { id, ...values }, { Location: `/api/v1/passwords/${id}` });
}

export async function getPassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);

	return respond(200, entryView(await owned(api, user, ctx)));
}

export async function replacePassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const body = await readBody(ctx);
	const values = entry(body);
	const times = importedTimes(body);
	const index = vaultIndex(new Input(body));
	const row = await owned(api, user, ctx);

	await indexed(api.database.editPassword(user.username, Number(row.id), { ...values, times }, index));

	return respond(200, { id: Number(row.id), ...values });
}

export async function deletePassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const index = vaultIndex(new Input(await optionalBody(ctx)));
	const row = await owned(api, user, ctx);

	await indexed(api.database.deletePassword(user.username, Number(row.id), index));

	return respond(204);
}

export async function updatePasswords(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));

	const updates = items(input, "passwords", MAX_BATCH).map((item, index) => {
		const id = item.id;
		if (!Number.isSafeInteger(id) || (id as number) < 1) throw invalid(`passwords[${index}].id`, "id must be the id of a stored password.");

		const fields = entryChanges(item, `passwords[${index}].`);
		if (Object.keys(fields).length === 0) throw invalid(`passwords[${index}]`, "Each change must contain at least one field.");

		return { id: id as number, fields, times: importedTimes(item, `passwords[${index}].`) };
	});

	if (!(await indexed(api.database.patchPasswords(user.username, updates, vaultIndex(input))))) {
		throw new ApiError(409, "VAULT_CHANGED", "Some of these passwords no longer exist. Load the vault again and retry.");
	}

	return respond(204);
}

export async function importPasswords(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));
	const entries = items(input, "passwords", MAX_BATCH).map((item, index) => ({
		...entry(item, `passwords[${index}].`),
		times: importedTimes(item, `passwords[${index}].`),
	}));

	const index = vaultIndex(input);
	await ensureRoom(api, user, entries.length);
	if (entries.length > 0 || index) await indexed(api.database.importPasswords(user.username, entries, index));

	return respond(201, { imported: entries.length });
}

export async function deleteAllPasswords(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));
	await confirmPassword(api, user, input);
	await indexed(api.database.deletePasswords(user.username, vaultIndex(input)));

	return respond(204);
}
