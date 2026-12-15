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
import { sessionLimits, type ClientKind, type Session } from "./session-store.ts";

const clients = new Set<ClientKind>([
	"web",
	"chromium-extension",
	"firefox-extension",
	"safari-extension",
	"android",
	"windows",
	"linux",
	"macos",
	"ios",
	"unknown",
]);

function sessionView(session: Session, current: string) {
	const limits = sessionLimits(session);
	return {
		id: session.id,
		client: session.client,
		version: session.version,
		createdAt: new Date(session.created).toISOString(),
		lastSeenAt: new Date(session.lastSeen).toISOString(),
		expiresAt: new Date(Math.min(session.created + limits.lifetime * 1000, session.lastSeen + limits.idle * 1000)).toISOString(),
		current: session.id === current,
		deviceBound: session.deviceBound === true,
		ipBound: session.ipBound !== false,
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

	// Only a device-bound session can follow its device to another network. The server allows it once the client
	// says it is an app or extension.
	const ipBound = input.has("ipBound") ? input.boolean("ipBound") : true;
	api.limiter.check("login", `user:${name}`);

	const user = await verifyLogin(api, await api.database.findUser(name), password);
	await requireSecondFactor(api, user, input);

	ctx.set("passkyUser", user.username);
	if (user.accessed !== today()) await api.database.updateLastAccess(user.username, today());

	// The key exchange runs only after the password and second factor were accepted.
	const device = deviceKey === undefined ? null : await bindDevice(deviceKey);
	if (deviceKey !== undefined && !device) throw invalid("deviceKey", "deviceKey must be an X448 and ML-KEM-1024 public key.");

	const session = await api.sessions.create(user.username, clientIp(ctx), device?.macKey, !ipBound);
	device?.macKey.fill(0);
	const current = (await api.database.findUser(user.username)) ?? user;

	return respond(201, {
		...session,
		...(device ? { deviceBound: true, deviceCiphertext: device.ciphertext, serverTime: Date.now() } : {}),
		...(device && !ipBound ? { ipBound: false } : {}),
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
	// A running session can only bind itself to an IP again. Turning that off takes a sign in with every factor.
	if (input.has("ipBound") && !input.boolean("ipBound")) throw invalid("ipBound", "A session can stop being bound to its IP only when it signs in.");
	const binds = input.has("ipBound");
	if (!binds || input.has("client") || input.has("version")) {
		const client = input.string("client", (value) => clients.has(value as ClientKind), "Unknown client type.") as ClientKind;
		const version = input.string("version", (value) => /^[0-9A-Za-z._-]{1,32}$/.test(value), "Invalid client version.");
		await api.sessions.updateClient(session, client, version);
	}
	if (binds) await api.sessions.bindToIp(session, clientIp(ctx));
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
