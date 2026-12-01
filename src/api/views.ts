import type { PasswordRow, UserRow, WebauthnCredentialRow } from "../types.ts";
import type { Api } from "./context.ts";

export async function accountView(api: Api, user: UserRow) {
	const [count, credentials] = await Promise.all([api.database.userPasswordCount(user.username), api.database.webauthnCredentials(user.username)]);
	const maxPasswords = Number(user.max_passwords);

	return {
		username: user.username,
		email: user.email,
		kdf: user.kdf,
		created: user.created,
		passwords: { count, max: maxPasswords < 0 ? null : maxPasswords },
		premiumExpires: user.premium_expires,
		secondFactor: {
			totp: user["2fa_secret"] !== null,
			yubikeys: user.yubico_otp?.split(";").filter(Boolean) ?? [],
			securityKeys: credentials.length,
			backupCodes: user.backup_codes?.split(";").filter(Boolean).length ?? 0,
		},
	};
}

export function entryView(row: PasswordRow) {
	return {
		id: Number(row.id),
		website: row.website,
		username: row.username,
		password: row.password,
		message: row.message,
		folder: row.folder ?? "",
		favorite: row.favorite ?? "",
		otp: row.otp ?? "",
		kind: row.kind ?? "",
		data: row.data ?? "",
		createdAt: isoTime(row.created_at),
		updatedAt: isoTime(row.updated_at),
		passwordChangedAt: isoTime(row.password_changed_at),
	};
}

function isoTime(value: number | bigint | null | undefined): string | null {
	return value === null || value === undefined ? null : new Date(Number(value)).toISOString();
}

export function credentialView(row: WebauthnCredentialRow) {
	return {
		id: row.credential_hash,
		name: row.name,
		transports: row.transports.split(",").filter(Boolean),
		created: row.created,
		lastUsed: row.last_used,
	};
}
