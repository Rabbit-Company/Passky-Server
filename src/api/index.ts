import type { Context, Web } from "@rabbit-company/web";

import { StoreUnavailableError } from "../cache.ts";
import { registerRouteLabels } from "../metrics.ts";
import { changeMasterPassword, deleteAccount, getAccount, redeemLicense } from "./account.ts";
import type { Api } from "./context.ts";
import { ApiError, failure, respond } from "./http.ts";
import { openApiDocument } from "./openapi.ts";
import {
	createPassword,
	deleteAllPasswords,
	deletePassword,
	getPassword,
	importPasswords,
	listPasswords,
	replacePassword,
	saveIndex,
	updatePasswords,
} from "./passwords.ts";
import { accountKdf, createAccount, serverInfo, usernameReminder } from "./public.ts";
import { addSecurityKey, listSecurityKeys, registrationOptions, removeSecurityKey, renameSecurityKey } from "./security-keys.ts";
import { createSession, deleteAllSessions, deleteCurrentSession, deleteSession, listSessions, updateCurrentSession } from "./sessions.ts";
import {
	acceptFolder,
	createFolder,
	createIdentity,
	createItem,
	deleteFolder,
	deleteIdentity,
	deleteItem,
	getContact,
	getFolder,
	getIdentity,
	leaveFolder,
	listFolders,
	saveState,
	updateFolder,
	updateItem,
} from "./sharing.ts";
import { addYubiKey, confirmTotp, disableTotp, regenerateBackupCodes, removeYubiKey, startTotp } from "./two-factor.ts";

export const API_PREFIX = "/api/v1";

type Method = "get" | "post" | "put" | "patch" | "delete";
type Handler = (ctx: Context, api: Api) => Promise<Response>;

export const routes: [Method, string, Handler][] = [
	["get", "/server", serverInfo],
	["get", "/openapi.json", async () => respond(200, openApiDocument)],

	["get", "/accounts/:username/kdf", accountKdf],
	["post", "/accounts", createAccount],
	["post", "/accounts/username-reminder", usernameReminder],

	["post", "/sessions", createSession],
	["get", "/sessions", listSessions],
	["delete", "/sessions/current", deleteCurrentSession],
	["patch", "/sessions/current", updateCurrentSession],
	["delete", "/sessions/:id", deleteSession],
	["delete", "/sessions", deleteAllSessions],

	["get", "/account", getAccount],
	["delete", "/account", deleteAccount],
	["put", "/account/master-password", changeMasterPassword],
	["post", "/account/license", redeemLicense],

	["post", "/account/totp", startTotp],
	["post", "/account/totp/confirm", confirmTotp],
	["delete", "/account/totp", disableTotp],
	["post", "/account/yubikeys", addYubiKey],
	["delete", "/account/yubikeys/:id", removeYubiKey],
	["post", "/account/backup-codes", regenerateBackupCodes],

	["post", "/account/security-keys/options", registrationOptions],
	["post", "/account/security-keys", addSecurityKey],
	["get", "/account/security-keys", listSecurityKeys],
	["patch", "/account/security-keys/:id", renameSecurityKey],
	["delete", "/account/security-keys/:id", removeSecurityKey],

	["get", "/passwords", listPasswords],
	["post", "/passwords", createPassword],
	["patch", "/passwords", updatePasswords],
	["delete", "/passwords", deleteAllPasswords],
	["post", "/passwords/import", importPasswords],
	["put", "/passwords/index", saveIndex],
	["get", "/passwords/:id", getPassword],
	["put", "/passwords/:id", replacePassword],
	["delete", "/passwords/:id", deletePassword],

	["get", "/sharing/identity", getIdentity],
	["put", "/sharing/identity", createIdentity],
	["delete", "/sharing/identity", deleteIdentity],
	["put", "/sharing/state", saveState],
	["get", "/sharing/identities/:username", getContact],
	["get", "/sharing/folders", listFolders],
	["post", "/sharing/folders", createFolder],
	["get", "/sharing/folders/:id", getFolder],
	["put", "/sharing/folders/:id", updateFolder],
	["delete", "/sharing/folders/:id", deleteFolder],
	["post", "/sharing/folders/:id/accept", acceptFolder],
	["delete", "/sharing/folders/:id/membership", leaveFolder],
	["post", "/sharing/folders/:id/items", createItem],
	["put", "/sharing/folders/:id/items/:uid", updateItem],
	["delete", "/sharing/folders/:id/items/:uid", deleteItem],
];

export function apiFailure(error: unknown): Response {
	if (error instanceof ApiError) return failure(error);
	if (error instanceof StoreUnavailableError) {
		return failure(
			new ApiError(503, "STORE_UNAVAILABLE", "The server can not reach its session store. Please try again shortly.", {}, { "Retry-After": "30" }),
		);
	}

	return failure(new ApiError(500, "INTERNAL_ERROR", "Something went wrong on the server. Please try again."));
}

export function withContextHeaders(ctx: { text: Context["text"] }, response: Response): Response {
	const headers = new Headers(ctx.text(null).headers);
	headers.delete("content-type");
	response.headers.forEach((value, name) => headers.set(name, value));

	return new Response(response.body, { status: response.status, headers });
}

export function installApi<T extends Record<string, unknown>>(app: Web<T>, api: Api): void {
	for (const [method, path, handler] of routes) {
		app[method](API_PREFIX + path, async (ctx) => {
			try {
				return withContextHeaders(ctx, await handler(ctx as unknown as Context, api));
			} catch (error) {
				return withContextHeaders(ctx, apiFailure(error));
			}
		});
	}

	registerRouteLabels(routes.map(([, path]) => API_PREFIX + path));
}
