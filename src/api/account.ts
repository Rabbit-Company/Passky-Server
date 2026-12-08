import type { Context } from "@rabbit-company/web";

import { config } from "../config.ts";
import { hashClientPassword } from "../security.ts";
import { today } from "../time.ts";
import type { EncryptedPasswordUpdate } from "../types.ts";
import { clientIp, signedIn, signOutEverywhere, type Api } from "./context.ts";
import { deviceBinding } from "./sessions.ts";
import { confirmPassword } from "./credentials.ts";
import { clientHash, items, kdf, submittedEntry, vaultIndex } from "./fields.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";
import { indexed } from "./passwords.ts";
import { accountView } from "./views.ts";

export async function getAccount(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);

	return respond(200, await accountView(api, user));
}

export async function deleteAccount(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));

	await api.database.deleteAccount(user.username);
	await signOutEverywhere(api, user.username);

	return respond(204);
}

function passwordUpdates(input: Input): EncryptedPasswordUpdate[] {
	return items(input, "passwords", 100_000).map((item, index) => {
		const id = item.id;
		if (!Number.isSafeInteger(id) || (id as number) < 1) throw invalid(`passwords[${index}].id`, "id must be the id of a stored password.");

		return { id: id as number, ...submittedEntry(item, `passwords[${index}].`) };
	});
}

function sharingUpdate(input: Input): { secrets: string; state: string | null } | undefined {
	const value = input.optionalObject("sharing");
	if (!value) return undefined;

	const sharing = new Input(value, "sharing.");
	const secrets = sharing.string("secrets", (text) => text.length > 0 && text.length <= 8_192, "secrets must be the encrypted sharing secrets.");
	const state = sharing.optionalString("state", (text) => text.length > 0 && text.length <= 1_048_576, "state must be the encrypted sharing state.") ?? null;

	return { secrets, state };
}

export async function changeMasterPassword(ctx: Context, api: Api): Promise<Response> {
	const { session, user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));

	await confirmPassword(api, user, input);
	const newPassword = clientHash(input, "newPassword");
	const parameters = kdf(input);
	const passwords = passwordUpdates(input);
	const sharing = sharingUpdate(input);
	const index = vaultIndex(input);

	const result = await indexed(api.database.changeMasterPassword(user.username, await hashClientPassword(newPassword), parameters, passwords, sharing, index));
	if (result === "items-need-update") throw new ApiError(409, "ITEMS_NOT_SENT", "Send kind and data for every item so SSH and PGP keys are re-encrypted too.");
	if (result === "sharing-needs-update") throw new ApiError(409, "SHARING_NOT_SENT", "Send the sharing secrets and state encrypted with the new key too.");
	if (result !== "changed") throw new ApiError(409, "VAULT_CHANGED", "Passwords were added or removed on another device. Load the vault again and retry.");

	await signOutEverywhere(api, user.username);

	// The new session stays bound to the key of the device that changed the password.
	return respond(200, { ...(await api.sessions.create(user.username, clientIp(ctx), session.macKey)), ...deviceBinding(session.macKey) });
}

export async function redeemLicense(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	api.limiter.check("sensitive", `user:${user.username}`);

	const key = new Input(await readBody(ctx)).string("license", (value) => value.length === 29, "license must be a 29 character license key.");
	const license = await api.database.findLicense(key);

	if (!license) throw new ApiError(422, "LICENSE_INVALID", "This license key does not exist.");
	if (license.linked !== null) throw new ApiError(409, "LICENSE_USED", "This license key was already used.");

	const expires = await api.database.redeemLicense(user.username, key, config.account.premiumMaxPasswords, today());
	if (expires === null) throw new ApiError(409, "LICENSE_USED", "This license key was already used.");

	return respond(200, await accountView(api, (await api.database.findUser(user.username))!));
}
