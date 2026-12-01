import type { Context } from "@rabbit-company/web";
import { verifyTOTP } from "@rabbit-company/totp";

import { createTwoFactorSecret, generateBackupCodes, verifyYubiOtp } from "../security.ts";
import type { UserRow } from "../types.ts";
import { signedIn, type Api } from "./context.ts";
import { confirmPassword } from "./credentials.ts";
import { ApiError, readBody, respond } from "./http.ts";
import { Input } from "./input.ts";
import { secondFactorMethods } from "./second-factor.ts";

const PENDING_TOTP_SECONDS = 600;
const MAX_YUBIKEYS = 5;

function codeList(codes: string): string[] {
	return codes.split(";");
}

export async function ensureBackupCodes(api: Api, user: UserRow): Promise<string[] | null> {
	if (user.backup_codes) return null;

	const codes = generateBackupCodes();
	await api.database.updateBackupCodes(user.username, codes);

	return codeList(codes);
}

export async function clearUnusedBackupCodes(api: Api, username: string): Promise<void> {
	const user = await api.database.findUser(username);
	if (user && (await secondFactorMethods(api, user)).length === 0) await api.database.updateBackupCodes(username, null);
}

export async function startTotp(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	if (user["2fa_secret"]) throw new ApiError(409, "TWO_FACTOR_ALREADY_ENABLED", "An authenticator app is already set up for this account.");

	const setup = createTwoFactorSecret(user.username);
	await api.cache.set(`totp-pending:${user.username}`, setup.secret, PENDING_TOTP_SECONDS);

	return respond(200, { secret: setup.secret, uri: setup.qrcode });
}

export async function confirmTotp(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	api.limiter.check("sensitive", `user:${user.username}`);

	const code = new Input(await readBody(ctx)).string("code", (value) => /^\d{6}$/.test(value), "code must be the 6 digit code from the authenticator app.");
	if (user["2fa_secret"]) throw new ApiError(409, "TWO_FACTOR_ALREADY_ENABLED", "An authenticator app is already set up for this account.");

	const secret = await api.cache.get(`totp-pending:${user.username}`);
	if (!secret) throw new ApiError(409, "TOTP_SETUP_EXPIRED", "Start the authenticator setup again.");
	if (!(await verifyTOTP(code, secret, { window: 1 })))
		throw new ApiError(422, "INVALID_SECOND_FACTOR", "The code from the authenticator app is incorrect.", { field: "code" });

	await api.cache.delete(`totp-pending:${user.username}`);
	await api.cache.set(`totp-used:${user.username}:${code}`, "1", 90);

	const codes = user.backup_codes ? null : generateBackupCodes();
	await api.database.enableTwoFactor(user.username, secret, codes ?? user.backup_codes!);

	return respond(200, { backupCodes: codes ? codeList(codes) : null });
}

export async function disableTotp(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));
	if (!user["2fa_secret"]) throw new ApiError(404, "NOT_FOUND", "No authenticator app is set up for this account.");

	await api.database.disableTwoFactor(user.username);
	await clearUnusedBackupCodes(api, user.username);

	return respond(204);
}

export async function addYubiKey(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	const input = new Input(await readBody(ctx));
	await confirmPassword(api, user, input);

	const otp = input.string("otp", (value) => /^[cbdefghijklnrtuv]{44}$/i.test(value), "otp must be the 44 character code a YubiKey types.");
	const id = otp.slice(0, 12).toLowerCase();
	const ids = user.yubico_otp?.split(";").filter(Boolean) ?? [];

	if (ids.includes(id)) throw new ApiError(409, "YUBIKEY_EXISTS", "This YubiKey is already linked to the account.");
	if (ids.length >= MAX_YUBIKEYS) throw new ApiError(409, "YUBIKEY_LIMIT_REACHED", `An account can have at most ${MAX_YUBIKEYS} YubiKeys.`);
	if (!(await verifyYubiOtp(otp)))
		throw new ApiError(422, "INVALID_SECOND_FACTOR", "Yubico did not accept this code. Touch the YubiKey again.", { field: "otp" });

	const codes = user.backup_codes ? null : generateBackupCodes();
	await api.database.updateYubiKeys(user.username, [...ids, id].join(";"), codes ?? user.backup_codes!);

	return respond(201, { id, backupCodes: codes ? codeList(codes) : null });
}

export async function removeYubiKey(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));

	const id = String(ctx.params.id).toLowerCase();
	const ids = user.yubico_otp?.split(";").filter(Boolean) ?? [];
	if (!ids.includes(id)) throw new ApiError(404, "NOT_FOUND", "This YubiKey is not linked to the account.");

	const remaining = ids.filter((value) => value !== id);
	await api.database.updateYubiKeys(user.username, remaining.length ? remaining.join(";") : null);
	await clearUnusedBackupCodes(api, user.username);

	return respond(204);
}

export async function regenerateBackupCodes(ctx: Context, api: Api): Promise<Response> {
	const { user } = await signedIn(ctx, api);
	await confirmPassword(api, user, new Input(await readBody(ctx)));

	if ((await secondFactorMethods(api, user)).length === 0)
		throw new ApiError(409, "TWO_FACTOR_DISABLED", "Set up two factor authentication before creating backup codes.");

	const codes = generateBackupCodes();
	await api.database.updateBackupCodes(user.username, codes);

	return respond(200, { backupCodes: codeList(codes) });
}
