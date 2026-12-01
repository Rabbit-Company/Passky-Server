import type { Context } from "@rabbit-company/web";

import { config } from "../config.ts";
import { sendUsernameReminder } from "../mail.ts";
import { hashClientPassword, isEmailValid } from "../security.ts";
import { clientIp, type Api } from "./context.ts";
import { clientHash, kdf, username } from "./fields.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input } from "./input.ts";

export async function serverInfo(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("default", `ip:${clientIp(ctx)}`);

	const [accounts, passwords] = await Promise.all([api.database.userCount(), api.database.passwordCount()]);

	return respond(200, {
		version: config.version,
		location: config.location,
		accounts: { count: accounts, max: config.account.maxAccounts > 0 ? config.account.maxAccounts : null },
		passwords: { count: passwords, maxPerAccount: config.account.maxPasswords < 0 ? null : config.account.maxPasswords },
		features: { securityKeys: api.webauthn !== null, usernameReminder: config.mail.enabled },
	});
}

const DECOY_KDF = "$argon2id$v=19$m=65536,t=3,p=4$";

async function decoyKdf(api: Api, name: string): Promise<string> {
	const secret = await api.database.setting("kdf-decoy-secret", () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))));
	const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const salt = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(name))).slice(0, 16);

	return DECOY_KDF + btoa(String.fromCharCode(...salt)).replace(/=+$/, "");
}

export async function accountKdf(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("kdf", `ip:${clientIp(ctx)}`);

	const name = username(new Input({ username: ctx.params.username }));
	const user = await api.database.findUser(name);

	return respond(200, { kdf: user ? user.kdf : await decoyKdf(api, name) });
}

export async function createAccount(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("register", `ip:${clientIp(ctx)}`);

	const input = new Input(await readBody(ctx));
	const name = username(input);
	const email = input.string("email", isEmailValid, "email must be a valid email address.").toLowerCase();
	const password = clientHash(input);
	const parameters = kdf(input);

	if (config.account.maxAccounts > 0 && (await api.database.userCount()) >= config.account.maxAccounts)
		throw new ApiError(403, "SERVER_FULL", "This server does not accept new accounts.");
	if (await api.database.usernameTaken(name)) throw new ApiError(409, "USERNAME_TAKEN", "This username is already taken.");

	const registration = await api.database.registerUser(
		name,
		email,
		await hashClientPassword(password),
		config.account.maxPasswords,
		parameters,
		config.account.maxAccounts,
	);
	if (registration === "full") throw new ApiError(403, "SERVER_FULL", "This server does not accept new accounts.");
	if (registration === "taken") throw new ApiError(409, "USERNAME_TAKEN", "This username is already taken.");

	return respond(201, { username: name });
}

export async function usernameReminder(ctx: Context, api: Api): Promise<Response> {
	if (!config.mail.enabled) throw new ApiError(503, "MAIL_DISABLED", "This server does not send emails.");

	const input = new Input(await readBody(ctx));
	const email = input.string("email", isEmailValid, "email must be a valid email address.").toLowerCase();

	api.limiter.check("reminder", `ip:${clientIp(ctx)}`);
	api.limiter.check("reminder", `email:${email}`);

	const usernames = await api.database.usernamesForEmail(email);
	if (usernames.length > 0) void sendUsernameReminder(email, usernames);

	return respond(202);
}
