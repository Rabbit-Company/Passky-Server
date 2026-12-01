import type { Context } from "@rabbit-company/web";

import type { UserRow } from "../types.ts";
import { signedIn, type Api } from "./context.ts";
import { confirmPassword } from "./credentials.ts";
import { entry, entryChanges, importedTimes, items, passwordId } from "./fields.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";
import { entryView } from "./views.ts";

const MAX_BATCH = 100_000;

function notFound(): ApiError {
	return new ApiError(404, "NOT_FOUND", "This password does not exist.");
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
	const { user } = await signedIn(ctx, api);

	return respond(200, { passwords: (await api.database.getPasswords(user.username)).map(entryView) });
}

export async function createPassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const values = entry(await readBody(ctx));

	await ensureRoom(api, user, 1);
	const id = await api.database.insertPassword(user.username, values);

	return respond(201, { id, ...values }, { Location: `/api/v1/passwords/${id}` });
}

export async function getPassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);

	return respond(200, entryView(await owned(api, user, ctx)));
}

export async function replacePassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const values = entry(await readBody(ctx));
	const row = await owned(api, user, ctx);

	await api.database.editPassword(user.username, Number(row.id), values);

	return respond(200, { id: Number(row.id), ...values });
}

export async function deletePassword(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const row = await owned(api, user, ctx);

	await api.database.deletePassword(user.username, Number(row.id));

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

		return { id: id as number, fields };
	});

	if (!(await api.database.patchPasswords(user.username, updates))) {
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

	await ensureRoom(api, user, entries.length);
	if (entries.length > 0) await api.database.importPasswords(user.username, entries);

	return respond(201, { imported: entries.length });
}

export async function deleteAllPasswords(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	await api.database.deletePasswords(user.username);

	return respond(204);
}
