import type { Context } from "@rabbit-company/web";

import { today } from "../time.ts";
import { clientIp, signedIn, signOutEverywhere, type Api } from "./context.ts";
import { verifyLogin } from "./credentials.ts";
import { clientHash, username } from "./fields.ts";
import { readBody, respond } from "./http.ts";
import { Input } from "./input.ts";
import { requireSecondFactor } from "./second-factor.ts";
import { accountView } from "./views.ts";

export async function createSession(ctx: Context, api: Api): Promise<Response> {
	api.limiter.check("login", `ip:${clientIp(ctx)}`);

	const input = new Input(await readBody(ctx));
	const name = username(input);
	const password = clientHash(input);

	api.limiter.check("login", `user:${name}`);

	const user = await verifyLogin(api, await api.database.findUser(name), password);
	await requireSecondFactor(api, user, input);

	ctx.set("passkyUser", user.username);
	if (user.accessed !== today()) await api.database.updateLastAccess(user.username, today());

	const session = await api.sessions.create(user.username);
	const current = (await api.database.findUser(user.username)) ?? user;

	return respond(201, { ...session, account: await accountView(api, current) });
}

export async function deleteCurrentSession(ctx: Context, api: Api): Promise<Response> {
	const { session } = await signedIn(ctx, api);
	await api.sessions.revoke(session);

	return respond(204);
}

export async function deleteAllSessions(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await signOutEverywhere(api, user.username);

	return respond(204);
}
