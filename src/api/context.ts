import type { Context } from "@rabbit-company/web";
import type { WebAuthn } from "@rabbit-company/webauthn";

import type { Cache } from "../cache.ts";
import type { Database } from "../database.ts";
import type { SecondFactorGuard } from "../second-factor-guard.ts";
import type { TokenStore } from "../tokens.ts";
import type { UserRow } from "../types.ts";
import { checkProof } from "./device-proof.ts";
import { ApiError } from "./http.ts";
import type { Limiter } from "./limits.ts";
import type { Session, SessionStore } from "./session-store.ts";

export interface Api {
	database: Database;
	sessions: SessionStore;
	tokens: TokenStore;
	cache: Cache;
	limiter: Limiter;
	webauthn: WebAuthn | null;
	secondFactors: SecondFactorGuard;
}

export interface Signed {
	session: Session;
	user: UserRow;
}

export function clientIp(ctx: Context): string {
	return ctx.clientIp ?? "0.0.0.0";
}

export async function authenticatedSession(ctx: Context, api: Api): Promise<Session> {
	const header = ctx.req.headers.get("authorization") ?? "";
	const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1] ?? "";
	const session = token ? await api.sessions.verify(token, clientIp(ctx), (macKey) => checkProof(ctx, api.cache, token, macKey)) : null;
	if (!session) {
		// Older clients only read the code, so a revoked session keeps it and says why in the details.
		const details = token && (await api.sessions.wasRevoked(token)) ? { reason: "REVOKED" } : {};
		throw new ApiError(401, "UNAUTHORIZED", "Sign in to continue.", details, { "WWW-Authenticate": "Bearer" });
	}
	ctx.set("passkyUser", session.username);
	api.limiter.check("default", `user:${session.username}`);
	return session;
}

export async function signedIn(ctx: Context, api: Api): Promise<Signed> {
	const session = await authenticatedSession(ctx, api);
	const user = await api.database.findUser(session.username);
	if (!user) throw new ApiError(401, "UNAUTHORIZED", "Sign in to continue.", {}, { "WWW-Authenticate": "Bearer" });

	return { session, user };
}

export async function signOutEverywhere(api: Api, username: string): Promise<void> {
	await api.sessions.revokeAll(username);
	await api.tokens.revoke(username);
}
