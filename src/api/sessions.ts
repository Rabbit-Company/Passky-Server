import type { Context } from "@rabbit-company/web";

import { today } from "../time.ts";
import { authenticatedSession, clientIp, signOutEverywhere, type Api } from "./context.ts";
import { verifyLogin } from "./credentials.ts";
import { clientHash, username } from "./fields.ts";
import { DEVICE_KEY_CHARACTERS, bindDevice } from "./device-proof.ts";
import { readBody, respond } from "./http.ts";
import { Input, invalid } from "./input.ts";
import { requireSecondFactor } from "./second-factor.ts";
import { accountView } from "./views.ts";
import { SESSION_IDLE_SECONDS, SESSION_LIFETIME_SECONDS, type ClientKind, type Session } from "./session-store.ts";

const clients = new Set<ClientKind>(["web", "chromium-extension", "firefox-extension", "android", "windows", "linux", "macos", "unknown"]);

function sessionView(session: Session, current: string) {
	return {
		id: session.id,
		client: session.client,
		version: session.version,
		createdAt: new Date(session.created).toISOString(),
		lastSeenAt: new Date(session.lastSeen).toISOString(),
		expiresAt: new Date(Math.min(session.created + SESSION_LIFETIME_SECONDS * 1000, session.lastSeen + SESSION_IDLE_SECONDS * 1000)).toISOString(),
		current: session.id === current,
		deviceBound: session.deviceBound === true,
	};
}

export async function createSession(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("login", `ip:${clientIp(ctx)}`);

	const input = new Input(await readBody(ctx));
	const name = username(input);
	const password = clientHash(input);
	const deviceKey = input.optionalString(
		"deviceKey",
		(value) => value.length === DEVICE_KEY_CHARACTERS,
		"deviceKey must be an X448 and ML-KEM-1024 public key.",
	);

	api.limiter.check("login", `user:${name}`);

	const user = await verifyLogin(api, await api.database.findUser(name), password);
	await requireSecondFactor(api, user, input);

	ctx.set("passkyUser", user.username);
	if (user.accessed !== today()) await api.database.updateLastAccess(user.username, today());

	// The key exchange runs only after the password and second factor were accepted.
	const device = deviceKey === undefined ? null : await bindDevice(deviceKey);
	if (deviceKey !== undefined && !device) throw invalid("deviceKey", "deviceKey must be an X448 and ML-KEM-1024 public key.");

	const session = await api.sessions.create(user.username, clientIp(ctx), device?.macKey);
	device?.macKey.fill(0);
	const current = (await api.database.findUser(user.username)) ?? user;

	return respond(201, {
		...session,
		...(device ? { deviceBound: true, deviceCiphertext: device.ciphertext, serverTime: Date.now() } : {}),
		account: await accountView(api, current),
	});
}

/** Tells a client its new session stays bound to the MAC key it has, with the server time to make proofs against. */
export function deviceBinding(macKey: Uint8Array | undefined): { deviceBound: true; serverTime: number } | Record<string, never> {
	return macKey ? { deviceBound: true, serverTime: Date.now() } : {};
}

export async function listSessions(ctx: Context, api: Api): Promise<Response> {
	const session = await authenticatedSession(ctx, api);
	const sessions = await api.sessions.list(session.username);
	return respond(200, { sessions: sessions.sort((left, right) => right.lastSeen - left.lastSeen).map((item) => sessionView(item, session.id)) });
}

export async function updateCurrentSession(ctx: Context, api: Api): Promise<Response> {
	const session = await authenticatedSession(ctx, api);
	const input = new Input(await readBody(ctx));
	const client = input.string("client", (value) => clients.has(value as ClientKind), "Unknown client type.") as ClientKind;
	const version = input.string("version", (value) => /^[0-9A-Za-z._-]{1,32}$/.test(value), "Invalid client version.");
	await api.sessions.updateClient(session, client, version);
	return respond(204);
}

export async function deleteSession(ctx: Context, api: Api): Promise<Response> {
	const session = await authenticatedSession(ctx, api);
	const id = ctx.params.id ?? "";
	if (!/^[0-9a-f-]{36}$/i.test(id) || !(await api.sessions.revokeById(session.username, id)))
		return respond(404, { error: { code: "NOT_FOUND", message: "Session not found.", details: {} } });
	return respond(204);
}

export async function deleteCurrentSession(ctx: Context, api: Api): Promise<Response> {
	const session = await authenticatedSession(ctx, api);
	await api.sessions.revoke(session);

	return respond(204);
}

export async function deleteAllSessions(ctx: Context, api: Api): Promise<Response> {
	const session = await authenticatedSession(ctx, api);
	await signOutEverywhere(api, session.username);

	return respond(204);
}
