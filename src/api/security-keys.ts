import type { Context } from "@rabbit-company/web";
import { WebAuthnError, type RegistrationResponseJSON, type Transport } from "@rabbit-company/webauthn";

import type { UserRow } from "../types.ts";
import { signedIn, type Api } from "./context.ts";
import { confirmPassword } from "./credentials.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";
import { credentialHash } from "./second-factor.ts";
import { clearUnusedBackupCodes, ensureBackupCodes } from "./two-factor.ts";
import { credentialView } from "./views.ts";

const CHALLENGE_SECONDS = 300;
const MAX_CREDENTIALS = 10;

function relyingParty(api: Api) {
	if (!api.webauthn) throw new ApiError(503, "WEBAUTHN_DISABLED", "This server does not support security keys.");
	return api.webauthn;
}

async function userHandle(username: string): Promise<Uint8Array> {
	const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`passky-webauthn:${username}`));
	return new Uint8Array(hash).slice(0, 16);
}

function transports(value: string): Transport[] {
	return value.split(",").filter(Boolean) as Transport[];
}

async function credentialFor(api: Api, user: UserRow, id: string) {
	const credential = (await api.database.webauthnCredentials(user.username)).find((row) => row.credential_hash === id);
	if (!credential) throw new ApiError(404, "NOT_FOUND", "This security key is not linked to the account.");

	return credential;
}

const nameMessage = "name must be 1 to 64 characters.";
const validName = (value: string) => value.trim().length > 0 && value.trim().length <= 64;

export async function registrationOptions(ctx: Context, api: Api): Promise<Response> {
	const webauthn = relyingParty(api);
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	const credentials = await api.database.webauthnCredentials(user.username);

	if (credentials.length >= MAX_CREDENTIALS)
		throw new ApiError(409, "SECURITY_KEY_LIMIT_REACHED", `An account can have at most ${MAX_CREDENTIALS} security keys.`);

	const { options, challenge } = webauthn.registrationOptions({
		user: { id: await userHandle(user.username), name: user.username, displayName: user.username },
		excludeCredentials: credentials.map((credential) => ({ id: credential.credential_id, transports: transports(credential.transports) })),
		userVerification: "discouraged",
		residentKey: "discouraged",
	});
	await api.cache.set(`webauthn-register:${user.username}`, challenge, CHALLENGE_SECONDS);

	return respond(200, options);
}

export async function addSecurityKey(ctx: Context, api: Api): Promise<Response> {
	const webauthn = relyingParty(api);
	const { user } = await signedIn(ctx, api);
	api.limiter.check("sensitive", `user:${user.username}`);

	const input = new Input(await readBody(ctx));
	const name = input.string("name", validName, nameMessage).trim();
	const response = input.object("credential") as unknown as RegistrationResponseJSON;

	const challenge = await api.cache.get(`webauthn-register:${user.username}`);
	if (!challenge) throw new ApiError(409, "WEBAUTHN_CHALLENGE_EXPIRED", "Request new registration options and try again.");
	await api.cache.delete(`webauthn-register:${user.username}`);

	let credential;
	try {
		credential = await webauthn.verifyRegistration(response, { challenge, userVerification: "discouraged" });
	} catch (error) {
		if (error instanceof WebAuthnError) throw invalid("credential", `The security key response was not accepted: ${error.message}`);
		throw error;
	}

	if ((await api.database.webauthnCredentials(user.username)).length >= MAX_CREDENTIALS) {
		throw new ApiError(409, "SECURITY_KEY_LIMIT_REACHED", `An account can have at most ${MAX_CREDENTIALS} security keys.`);
	}

	const hash = await credentialHash(credential.id);
	const added = await api.database.addWebauthnCredential(user.username, {
		hash,
		id: credential.id,
		publicKey: credential.publicKey,
		signCount: credential.signCount,
		transports: credential.transports.join(","),
		name,
	});
	if (!added) throw new ApiError(409, "SECURITY_KEY_EXISTS", "This security key is already registered.");

	const backupCodes = await ensureBackupCodes(api, user);

	return respond(201, { securityKey: credentialView(await credentialFor(api, user, hash)), backupCodes });
}

export async function listSecurityKeys(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);

	return respond(200, { securityKeys: (await api.database.webauthnCredentials(user.username)).map(credentialView) });
}

export async function renameSecurityKey(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const name = new Input(await readBody(ctx)).string("name", validName, nameMessage).trim();
	const credential = await credentialFor(api, user, String(ctx.params.id));

	await api.database.renameWebauthnCredential(user.username, credential.credential_hash, name);

	return respond(200, credentialView({ ...credential, name }));
}

export async function removeSecurityKey(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	const credential = await credentialFor(api, user, String(ctx.params.id));

	await api.database.deleteWebauthnCredential(user.username, credential.credential_hash);
	await clearUnusedBackupCodes(api, user.username);

	return respond(204);
}
