export interface UserRow {
	user_id: number | bigint;
	username: string;
	email: string;
	password: string;
	kdf: string | null;
	"2fa_secret": string | null;
	yubico_otp: string | null;
	backup_codes: string | null;
	max_passwords: number | bigint;
	premium_expires: string | null;
	created: string;
	accessed: string;
	vault_index?: string | null;
	vault_index_revision?: number | bigint;
}

export interface PasswordRow {
	id: number | bigint;
	website: string;
	username: string;
	password: string;
	message: string;
	folder: string;
	favorite: string;
	otp: string;
	kind: string;
	data: string;
	created_at: number | bigint | null;
	updated_at: number | bigint | null;
	password_changed_at: number | bigint | null;
}

export interface EntryTimes {
	created?: number;
	updated?: number;
	passwordChanged?: number;
}

export interface LicenseRow {
	license: string;
	duration: number | bigint;
	created: string;
	used: string | null;
	linked: string | null;
}

export interface EncryptedPasswordInput {
	website: string;
	username: string;
	password: string;
	message: string;
	folder?: string | undefined;
	favorite?: string | undefined;
	otp?: string | undefined;
	kind?: string | undefined;
	data?: string | undefined;
	times?: EntryTimes | undefined;
}

/** A new encrypted vault index and the index revision the change was based on. */
export interface VaultIndexUpdate {
	data: string;
	revision: number;
}

export interface EncryptedPasswordUpdate extends EncryptedPasswordInput {
	id: number;
	folder: string;
	favorite: string;
	otp: string;
}

export interface ReportRow {
	date: string;
	newcomers: number;
}

export interface AdminAccountRow {
	user_id: number;
	username: string;
	email: string;
	created: string;
	accessed: string;
	passwords: number;
	max_passwords: number;
	premium_expires: string | null;
	upgraded: boolean;
	totp: boolean;
	yubikeys: number;
	security_keys: number;
	backup_codes: number;
	shared_folders: number;
}

export interface AdminAccountStats {
	accounts: number;
	passwords: number;
	premiumAccounts: number;
	upgradedAccounts: number;
}

export interface AdminSharingStats {
	identities: number;
	folders: number;
	members: number;
	invitations: number;
	items: number;
}

export interface AdminLicenseStats {
	licenses: number;
	unusedLicenses: number;
}

export interface WebauthnCredentialRow {
	credential_hash: string;
	owner: string;
	credential_id: string;
	public_key: string;
	sign_count: number | bigint;
	transports: string;
	name: string;
	created: string;
	last_used: string | null;
}
