import type { AuthenticationResponseJSON } from "@rabbit-company/webauthn";
import { WebAuthnError } from "@rabbit-company/webauthn";
import { verifyTOTP } from "@rabbit-company/totp";

import { constantTimeEqual, normalizeBackupCode, verifyYubiOtp } from "../security.ts";
import { SECOND_FACTOR_WINDOW_SECONDS } from "../second-factor-guard.ts";
import { today } from "../time.ts";
import type { UserRow } from "../types.ts";
import type { Api } from "./context.ts";
import { ApiError } from "./http.ts";
import type { Input } from "./input.ts";

export type SecondFactorMethod = "totp" | "yubikey" | "security-key" | "backup-code";

const CHALLENGE_SECONDS = 300;
const TOTP_REUSE_SECONDS = 90;

export async function credentialHash(credentialId: string): Promise<string> {
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(credentialId)));
	return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function secondFactorMethods(api: Api, user: UserRow): Promise<SecondFactorMethod[]> {
	const methods: SecondFactorMethod[] = [];
	if (user["2fa_secret"]) methods.push("totp");
	if (user.yubico_otp) methods.push("yubikey");
	if (await api.database.hasWebauthnCredentials(user.username)) methods.push("security-key");
	if (methods.length > 0 && user.backup_codes) methods.push("backup-code");

	return methods;
}

async function webauthnOptions(api: Api, user: UserRow) {
	const credentials = await api.database.webauthnCredentials(user.username);
	const { options, challenge } = api.webauthn!.authenticationOptions({
		allowCredentials: credentials.map((credential) => ({
			id: credential.credential_id,
			transports: credential.transports.split(",").filter(Boolean) as never,
		})),
		userVerification: "discouraged",
	});
	await api.cache.set(`webauthn-login:${user.username}`, challenge, CHALLENGE_SECONDS);

	return options;
}

async function verifyWebauthn(api: Api, user: UserRow, response: AuthenticationResponseJSON): Promise<boolean> {
	const challenge = await api.cache.get(`webauthn-login:${user.username}`);
	if (!api.webauthn || !challenge || typeof response?.rawId !== "string") return false;
	await api.cache.delete(`webauthn-login:${user.username}`);

	const hash = await credentialHash(response.rawId);
	const stored = (await api.database.webauthnCredentials(user.username)).find((credential) => credential.credential_hash === hash);
	if (!stored) return false;

	try {
		const result = await api.webauthn.verifyAuthentication(response, {
			challenge,
			credential: { id: stored.credential_id, publicKey: stored.public_key, signCount: Number(stored.sign_count) },
		});
		await api.database.useWebauthnCredential(user.username, hash, result.signCount, today());
		return true;
	} catch (error) {
		if (error instanceof WebAuthnError) return false;
		throw error;
	}
}

async function verifyTotpOnce(api: Api, user: UserRow, code: string): Promise<boolean> {
	if (!user["2fa_secret"] || !/^\d{6}$/.test(code)) return false;

	if (!(await verifyTOTP(code, user["2fa_secret"], { window: 1 }))) return false;
	return api.cache.add(`totp-used:${user.username}:${code}`, "1", TOTP_REUSE_SECONDS);
}

async function verifyBackupCode(api: Api, user: UserRow, code: string): Promise<boolean> {
	if (!user.backup_codes) return false;

	const codes = user.backup_codes.split(";").filter(Boolean);
	const wanted = normalizeBackupCode(code);
	const index = codes.findIndex((candidate) => constantTimeEqual(normalizeBackupCode(candidate), wanted));
	if (index < 0) return false;

	codes.splice(index, 1);
	return api.database.consumeBackupCodes(user.username, user.backup_codes, codes.length ? codes.join(";") : null);
}

export async function requireSecondFactor(api: Api, user: UserRow, input: Input): Promise<void> {
	const methods = await secondFactorMethods(api, user);
	if (methods.length === 0) return;

	const otp = input.optionalString("otp", (value) => value.length <= 64, "otp must be a code.")?.trim();
	const backupCode = input.optionalString("backupCode", (value) => value.length <= 32, "backupCode must be a backup code.");
	const securityKey = input.optionalObject("securityKey") as AuthenticationResponseJSON | undefined;

	if (!otp && !backupCode && !securityKey) {
		throw new ApiError(401, "SECOND_FACTOR_REQUIRED", "This account uses two factor authentication.", {
			methods,
			...(methods.includes("security-key") && api.webauthn ? { securityKey: await webauthnOptions(api, user) } : {}),
		});
	}

	if (await api.secondFactors.locked(user.username)) {
		throw new ApiError(
			429,
			"RATE_LIMITED",
			"Too many wrong two factor codes. Please wait before trying again.",
			{ retryAfter: SECOND_FACTOR_WINDOW_SECONDS },
			{ "Retry-After": String(SECOND_FACTOR_WINDOW_SECONDS) },
		);
	}

	let valid = false;
	if (otp && otp.length === 6) valid = await verifyTotpOnce(api, user, otp);
	else if (otp && otp.length === 44 && user.yubico_otp) valid = user.yubico_otp.split(";").includes(otp.slice(0, 12)) && (await verifyYubiOtp(otp));
	else if (securityKey && methods.includes("security-key")) valid = await verifyWebauthn(api, user, securityKey);
	else if (backupCode && methods.includes("backup-code")) valid = await verifyBackupCode(api, user, backupCode);

	if (!valid) {
		await api.secondFactors.failed(user.username);
		throw new ApiError(401, "INVALID_SECOND_FACTOR", "The two factor code or security key was not accepted.", { methods });
	}
	await api.secondFactors.passed(user.username);
}
