import { SQL } from "bun";

import { config, isMysql, isSqlite } from "./config.ts";
import { SharingStore } from "./sharing-store.ts";
import { addDays, dateOnly } from "./time.ts";
import type {
	AdminAccountRow,
	AdminAccountStats,
	AdminLicenseStats,
	AdminSharingStats,
	EncryptedPasswordInput,
	EncryptedPasswordUpdate,
	EntryTimes,
	LicenseRow,
	PasswordRow,
	ReportRow,
	UserRow,
	VaultIndexUpdate,
	WebauthnCredentialRow,
} from "./types.ts";

const sqliteSchema = [
	`CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY AUTOINCREMENT,
    username VARCHAR(30) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    kdf VARCHAR(255),
    "2fa_secret" VARCHAR(20),
    yubico_otp VARCHAR(64),
    backup_codes VARCHAR(255),
    max_passwords INTEGER NOT NULL DEFAULT 1000,
    premium_expires DATE,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    accessed DATE NOT NULL DEFAULT CURRENT_DATE,
    vault_index TEXT,
    vault_index_revision BIGINT NOT NULL DEFAULT 0
  )`,
	`CREATE TABLE IF NOT EXISTS passwords (
    password_id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner VARCHAR(30) NOT NULL,
    website VARCHAR(255) NOT NULL,
    username VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    message VARCHAR(10000) NOT NULL,
    folder VARCHAR(255) NOT NULL DEFAULT '',
    favorite VARCHAR(255) NOT NULL DEFAULT '',
    otp VARCHAR(1024) NOT NULL DEFAULT '',
    kind VARCHAR(255) NOT NULL DEFAULT '',
    data TEXT,
    created_at BIGINT,
    updated_at BIGINT,
    password_changed_at BIGINT
  )`,
	`CREATE TABLE IF NOT EXISTS licenses (
    license VARCHAR(30) PRIMARY KEY,
    duration INTEGER NOT NULL DEFAULT 365,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    used DATE,
    linked VARCHAR(30)
  )`,
	"CREATE INDEX IF NOT EXISTS owner_idx ON passwords (owner)",
	`CREATE TABLE IF NOT EXISTS webauthn_credentials (
    credential_hash CHAR(64) PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    credential_id VARCHAR(1400) NOT NULL,
    public_key VARCHAR(2048) NOT NULL,
    sign_count BIGINT NOT NULL DEFAULT 0,
    transports VARCHAR(100) NOT NULL DEFAULT '',
    name VARCHAR(64) NOT NULL,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    last_used DATE
  )`,
	"CREATE INDEX IF NOT EXISTS webauthn_owner_idx ON webauthn_credentials (owner)",
	`CREATE TABLE IF NOT EXISTS settings (
    name VARCHAR(64) PRIMARY KEY,
    value VARCHAR(255) NOT NULL
  )`,
	`CREATE TABLE IF NOT EXISTS sharing_identities (
    username VARCHAR(30) NOT NULL PRIMARY KEY,
    bundle TEXT NOT NULL,
    signature TEXT NOT NULL,
    secrets TEXT NOT NULL,
    state TEXT,
    state_revision BIGINT NOT NULL DEFAULT 0
  )`,
	`CREATE TABLE IF NOT EXISTS shared_folders (
    folder_id VARCHAR(22) NOT NULL PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    manifest TEXT NOT NULL,
    revision BIGINT NOT NULL,
    epoch BIGINT NOT NULL,
    name TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`,
	`CREATE TABLE IF NOT EXISTS folder_members (
    folder_id VARCHAR(22) NOT NULL,
    username VARCHAR(30) NOT NULL,
    role VARCHAR(10) NOT NULL,
    accepted SMALLINT NOT NULL DEFAULT 0,
    grant_data TEXT,
    PRIMARY KEY (folder_id, username)
  )`,
	`CREATE TABLE IF NOT EXISTS shared_items (
    folder_id VARCHAR(22) NOT NULL,
    uid VARCHAR(22) NOT NULL,
    item TEXT NOT NULL,
    revision BIGINT NOT NULL,
    author VARCHAR(30) NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (folder_id, uid)
  )`,
	"CREATE INDEX IF NOT EXISTS shared_folders_owner_idx ON shared_folders (owner)",
	"CREATE INDEX IF NOT EXISTS folder_members_username_idx ON folder_members (username)",
] as const;

const mysqlSchema = [
	`CREATE TABLE IF NOT EXISTS users (
    user_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username CHAR(30) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    kdf VARCHAR(255),
    \`2fa_secret\` CHAR(20),
    yubico_otp VARCHAR(64),
    backup_codes VARCHAR(255),
    max_passwords INT NOT NULL DEFAULT 1000,
    premium_expires DATE,
    created DATE NOT NULL DEFAULT (CURRENT_DATE),
    accessed DATE NOT NULL DEFAULT (CURRENT_DATE),
    vault_index MEDIUMTEXT,
    vault_index_revision BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS passwords (
    password_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    owner CHAR(30) NOT NULL,
    website VARCHAR(255) NOT NULL,
    username VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    message VARCHAR(10000) NOT NULL,
    folder VARCHAR(255) NOT NULL DEFAULT '',
    favorite VARCHAR(255) NOT NULL DEFAULT '',
    otp VARCHAR(1024) NOT NULL DEFAULT '',
    kind VARCHAR(255) NOT NULL DEFAULT '',
    data MEDIUMTEXT,
    created_at BIGINT,
    updated_at BIGINT,
    password_changed_at BIGINT,
    INDEX owner_idx (owner)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS licenses (
    license CHAR(30) NOT NULL PRIMARY KEY,
    duration INT NOT NULL DEFAULT 365,
    created DATE NOT NULL DEFAULT (CURRENT_DATE),
    used DATE,
    linked CHAR(30)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS webauthn_credentials (
    credential_hash CHAR(64) NOT NULL PRIMARY KEY,
    owner CHAR(30) NOT NULL,
    credential_id VARCHAR(1400) NOT NULL,
    public_key VARCHAR(2048) NOT NULL,
    sign_count BIGINT NOT NULL DEFAULT 0,
    transports VARCHAR(100) NOT NULL DEFAULT '',
    name VARCHAR(64) NOT NULL,
    created DATE NOT NULL DEFAULT (CURRENT_DATE),
    last_used DATE,
    INDEX webauthn_owner_idx (owner)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS settings (
    name VARCHAR(64) NOT NULL PRIMARY KEY,
    value VARCHAR(255) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS sharing_identities (
    username VARCHAR(30) NOT NULL PRIMARY KEY,
    bundle TEXT NOT NULL,
    signature TEXT NOT NULL,
    secrets TEXT NOT NULL,
    state MEDIUMTEXT,
    state_revision BIGINT NOT NULL DEFAULT 0
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS shared_folders (
    folder_id VARCHAR(22) NOT NULL PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    manifest MEDIUMTEXT NOT NULL,
    revision BIGINT NOT NULL,
    epoch BIGINT NOT NULL,
    name TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    INDEX shared_folders_owner_idx (owner)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS folder_members (
    folder_id VARCHAR(22) NOT NULL,
    username VARCHAR(30) NOT NULL,
    role VARCHAR(10) NOT NULL,
    accepted SMALLINT NOT NULL DEFAULT 0,
    grant_data TEXT,
    PRIMARY KEY (folder_id, username),
    INDEX folder_members_username_idx (username)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
	`CREATE TABLE IF NOT EXISTS shared_items (
    folder_id VARCHAR(22) NOT NULL,
    uid VARCHAR(22) NOT NULL,
    item MEDIUMTEXT NOT NULL,
    revision BIGINT NOT NULL,
    author VARCHAR(30) NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (folder_id, uid)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
] as const;

const postgresSchema = [
	`CREATE TABLE IF NOT EXISTS users (
    user_id BIGSERIAL PRIMARY KEY,
    username VARCHAR(30) NOT NULL UNIQUE,
    email VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    kdf VARCHAR(255),
    "2fa_secret" VARCHAR(20),
    yubico_otp VARCHAR(64),
    backup_codes VARCHAR(255),
    max_passwords INTEGER NOT NULL DEFAULT 1000,
    premium_expires DATE,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    accessed DATE NOT NULL DEFAULT CURRENT_DATE,
    vault_index TEXT,
    vault_index_revision BIGINT NOT NULL DEFAULT 0
  )`,
	`CREATE TABLE IF NOT EXISTS passwords (
    password_id BIGSERIAL PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    website VARCHAR(255) NOT NULL,
    username VARCHAR(255) NOT NULL,
    password VARCHAR(255) NOT NULL,
    message VARCHAR(10000) NOT NULL,
    folder VARCHAR(255) NOT NULL DEFAULT '',
    favorite VARCHAR(255) NOT NULL DEFAULT '',
    otp VARCHAR(1024) NOT NULL DEFAULT '',
    kind VARCHAR(255) NOT NULL DEFAULT '',
    data TEXT,
    created_at BIGINT,
    updated_at BIGINT,
    password_changed_at BIGINT
  )`,
	`CREATE TABLE IF NOT EXISTS licenses (
    license VARCHAR(30) PRIMARY KEY,
    duration INTEGER NOT NULL DEFAULT 365,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    used DATE,
    linked VARCHAR(30)
  )`,
	"CREATE INDEX IF NOT EXISTS owner_idx ON passwords (owner)",
	`CREATE TABLE IF NOT EXISTS webauthn_credentials (
    credential_hash CHAR(64) PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    credential_id VARCHAR(1400) NOT NULL,
    public_key VARCHAR(2048) NOT NULL,
    sign_count BIGINT NOT NULL DEFAULT 0,
    transports VARCHAR(100) NOT NULL DEFAULT '',
    name VARCHAR(64) NOT NULL,
    created DATE NOT NULL DEFAULT CURRENT_DATE,
    last_used DATE
  )`,
	"CREATE INDEX IF NOT EXISTS webauthn_owner_idx ON webauthn_credentials (owner)",
	`CREATE TABLE IF NOT EXISTS settings (
    name VARCHAR(64) PRIMARY KEY,
    value VARCHAR(255) NOT NULL
  )`,
	`CREATE TABLE IF NOT EXISTS sharing_identities (
    username VARCHAR(30) NOT NULL PRIMARY KEY,
    bundle TEXT NOT NULL,
    signature TEXT NOT NULL,
    secrets TEXT NOT NULL,
    state TEXT,
    state_revision BIGINT NOT NULL DEFAULT 0
  )`,
	`CREATE TABLE IF NOT EXISTS shared_folders (
    folder_id VARCHAR(22) NOT NULL PRIMARY KEY,
    owner VARCHAR(30) NOT NULL,
    manifest TEXT NOT NULL,
    revision BIGINT NOT NULL,
    epoch BIGINT NOT NULL,
    name TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL
  )`,
	`CREATE TABLE IF NOT EXISTS folder_members (
    folder_id VARCHAR(22) NOT NULL,
    username VARCHAR(30) NOT NULL,
    role VARCHAR(10) NOT NULL,
    accepted SMALLINT NOT NULL DEFAULT 0,
    grant_data TEXT,
    PRIMARY KEY (folder_id, username)
  )`,
	`CREATE TABLE IF NOT EXISTS shared_items (
    folder_id VARCHAR(22) NOT NULL,
    uid VARCHAR(22) NOT NULL,
    item TEXT NOT NULL,
    revision BIGINT NOT NULL,
    author VARCHAR(30) NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (folder_id, uid)
  )`,
	"CREATE INDEX IF NOT EXISTS shared_folders_owner_idx ON shared_folders (owner)",
	"CREATE INDEX IF NOT EXISTS folder_members_username_idx ON folder_members (username)",
] as const;

class VaultChangedError extends Error {}

/** The vault index changed since the client read it: another device saved first. */
export class VaultIndexChangedError extends Error {}

/** The account keeps a vault index, but the change came without one, from an older client. */
export class VaultIndexRequiredError extends Error {}

class ItemsNeedUpdateError extends Error {}

class SharingNeedsUpdateError extends Error {}

function sameIds(current: number[], submitted: number[]): boolean {
	if (current.length !== submitted.length) return false;

	const remaining = new Set(current);

	return submitted.every((id) => remaining.delete(id));
}

function normalizeUser(row: UserRow): UserRow {
	return {
		...row,
		premium_expires: dateOnly(row.premium_expires),
		created: dateOnly(row.created) ?? "",
		accessed: dateOnly(row.accessed) ?? "",
	};
}

const stamped = new WeakMap<EncryptedPasswordInput, { created: number; updated: number; passwordChanged: number }>();

function stamps(input: EncryptedPasswordInput): { created: number; updated: number; passwordChanged: number } {
	let times = stamped.get(input);
	if (!times) {
		const created = input.times?.created ?? Date.now();
		times = { created, updated: input.times?.updated ?? created, passwordChanged: input.times?.passwordChanged ?? created };
		stamped.set(input, times);
	}
	return times;
}

export type Registration = "created" | "full" | "taken";

export class Database {
	private readonly settings = new Map<string, string>();
	private registrations: Promise<unknown> = Promise.resolve();
	private readonly client =
		isMysql() && config.database.mysqlSsl
			? new SQL({
					url: config.database.url,
					adapter: "mysql",
					tls: {
						rejectUnauthorized: true,
						ca: Bun.file(config.database.mysqlSslCa),
					},
				})
			: new SQL(config.database.url);
	readonly sharing = new SharingStore(this.client);

	async initialize(): Promise<void> {
		const schema = isSqlite() ? sqliteSchema : isMysql() ? mysqlSchema : postgresSchema;

		for (const statement of schema) {
			try {
				await this.client.unsafe(statement);
			} catch (error) {
				if (!(await this.tablesExist())) throw error;
			}
		}

		await this.addMissingColumns();
	}

	private async addMissingColumns(): Promise<void> {
		const columns: [() => Promise<unknown>, string][] = [
			[() => this.client`SELECT kdf FROM users LIMIT 1`, "ALTER TABLE users ADD COLUMN kdf VARCHAR(255)"],
			[() => this.client`SELECT folder FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN folder VARCHAR(255) NOT NULL DEFAULT ''"],
			[() => this.client`SELECT favorite FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN favorite VARCHAR(255) NOT NULL DEFAULT ''"],
			[() => this.client`SELECT otp FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN otp VARCHAR(1024) NOT NULL DEFAULT ''"],
			[() => this.client`SELECT kind FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN kind VARCHAR(255) NOT NULL DEFAULT ''"],
			[
				() => this.client`SELECT data FROM passwords LIMIT 1`,
				isMysql() ? "ALTER TABLE passwords ADD COLUMN data MEDIUMTEXT" : "ALTER TABLE passwords ADD COLUMN data TEXT",
			],
			[() => this.client`SELECT created_at FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN created_at BIGINT"],
			[() => this.client`SELECT updated_at FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN updated_at BIGINT"],
			[() => this.client`SELECT password_changed_at FROM passwords LIMIT 1`, "ALTER TABLE passwords ADD COLUMN password_changed_at BIGINT"],
			[
				() => this.client`SELECT vault_index FROM users LIMIT 1`,
				isMysql() ? "ALTER TABLE users ADD COLUMN vault_index MEDIUMTEXT" : "ALTER TABLE users ADD COLUMN vault_index TEXT",
			],
			[() => this.client`SELECT vault_index_revision FROM users LIMIT 1`, "ALTER TABLE users ADD COLUMN vault_index_revision BIGINT NOT NULL DEFAULT 0"],
		];

		for (const [exists, statement] of columns) {
			try {
				await exists();
			} catch {
				await this.client.unsafe(statement);
			}
		}

		await this.widenBackupCodes();
		await this.widenSharingSignatures();
		await this.sharing.removeLegacy();

		const now = Date.now();
		await this.client`UPDATE passwords SET created_at = ${now} WHERE created_at IS NULL`;
		await this.client`UPDATE passwords SET updated_at = created_at WHERE updated_at IS NULL`;
		await this.client`UPDATE passwords SET password_changed_at = created_at WHERE password_changed_at IS NULL`;
	}

	private async widenBackupCodes(): Promise<void> {
		if (isSqlite()) return;

		const schema = isMysql() ? "DATABASE()" : "current_schema()";
		const [column] = await this.client.unsafe(
			`SELECT character_maximum_length AS length FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = 'users' AND column_name = 'backup_codes'`,
		);
		if (!column || Number(column.length) >= 255) return;

		await this.client.unsafe(
			isMysql() ? "ALTER TABLE users MODIFY backup_codes VARCHAR(255)" : "ALTER TABLE users ALTER COLUMN backup_codes TYPE VARCHAR(255)",
		);
	}

	/** Sharing version 2 signs with Ed25519 and ML-DSA-87 together, so identity signatures no longer fit 128 characters. */
	private async widenSharingSignatures(): Promise<void> {
		if (isSqlite()) return;

		const schema = isMysql() ? "DATABASE()" : "current_schema()";
		const [column] = await this.client.unsafe(
			`SELECT character_maximum_length AS length FROM information_schema.columns WHERE table_schema = ${schema} AND table_name = 'sharing_identities' AND column_name = 'signature'`,
		);
		if (!column || column.length === null || Number(column.length) > 65_000) return;

		await this.client.unsafe(
			isMysql() ? "ALTER TABLE sharing_identities MODIFY signature TEXT NOT NULL" : "ALTER TABLE sharing_identities ALTER COLUMN signature TYPE TEXT",
		);
	}

	private async tablesExist(): Promise<boolean> {
		try {
			await Promise.all([this.client`SELECT 1 FROM users LIMIT 1`, this.client`SELECT 1 FROM passwords LIMIT 1`, this.client`SELECT 1 FROM licenses LIMIT 1`]);

			return true;
		} catch {
			return false;
		}
	}

	async close(): Promise<void> {
		await this.client.close();
	}

	async userCount(): Promise<number> {
		const rows = await this.client`SELECT COUNT(*) AS amount FROM users`;

		return Number(rows[0]?.amount ?? 0);
	}

	async passwordCount(): Promise<number> {
		const rows = await this.client`SELECT COUNT(*) AS amount FROM passwords`;

		return Number(rows[0]?.amount ?? 0);
	}

	async userPasswordCount(owner: string): Promise<number> {
		const rows = await this.client`SELECT COUNT(*) AS amount FROM passwords WHERE owner = ${owner}`;

		return Number(rows[0]?.amount ?? 0);
	}

	async usernameTaken(username: string): Promise<boolean> {
		const rows = await this.client`SELECT user_id FROM users WHERE username = ${username} LIMIT 1`;

		return rows.length > 0;
	}

	async findUser(username: string): Promise<UserRow | null> {
		const rows = await this.client`SELECT * FROM users WHERE username = ${username} LIMIT 1`;

		return rows[0] ? normalizeUser(rows[0] as UserRow) : null;
	}

	async createUser(username: string, email: string, password: string, maxPasswords: number, kdf: string | null = null): Promise<void> {
		await this.client`
      INSERT INTO users (username, email, password, kdf, max_passwords)
      VALUES (${username}, ${email}, ${password}, ${kdf}, ${maxPasswords})
    `;
	}

	registerUser(username: string, email: string, password: string, maxPasswords: number, kdf: string | null, maxAccounts: number): Promise<Registration> {
		const registration = this.registrations.then(async (): Promise<Registration> => {
			if (maxAccounts > 0 && (await this.userCount()) >= maxAccounts) return "full";
			if (await this.usernameTaken(username)) return "taken";

			try {
				await this.createUser(username, email, password, maxPasswords, kdf);
				return "created";
			} catch (error) {
				if (await this.usernameTaken(username)) return "taken";
				throw error;
			}
		});
		this.registrations = registration.catch(() => undefined);

		return registration;
	}

	async updateUserPassword(username: string, password: string): Promise<void> {
		await this.client`UPDATE users SET password = ${password} WHERE username = ${username}`;
	}

	async updateLastAccess(username: string, accessed: string): Promise<void> {
		await this.client`UPDATE users SET accessed = ${accessed} WHERE username = ${username}`;
	}

	async getPasswords(owner: string): Promise<PasswordRow[]> {
		return (await this.getVault(owner)).passwords;
	}

	async getVaultRevision(owner: string): Promise<number> {
		const [row] = await this.client`SELECT vault_index_revision FROM users WHERE username = ${owner}`;
		return Number(row?.vault_index_revision ?? 0);
	}

	/**
	 * The vault and its index, read together so a change saved at the same moment can not land between the two reads.
	 * Changes lock the account's row first, and this read waits on that lock.
	 */
	async getVault(owner: string): Promise<{ passwords: PasswordRow[]; index: VaultIndexUpdate | null }> {
		return this.client.begin(async (transaction) => {
			const [user] = isSqlite()
				? await transaction`SELECT vault_index, vault_index_revision FROM users WHERE username = ${owner}`
				: isMysql()
					? await transaction`SELECT vault_index, vault_index_revision FROM users WHERE username = ${owner} LOCK IN SHARE MODE`
					: await transaction`SELECT vault_index, vault_index_revision FROM users WHERE username = ${owner} FOR SHARE`;
			const rows = await transaction`
        SELECT password_id AS id, website, username, password, message, folder, favorite, otp, kind, COALESCE(data, '') AS data, created_at, updated_at, password_changed_at
        FROM passwords
        WHERE owner = ${owner}
      `;

			const revision = Number(user?.vault_index_revision ?? 0);
			return {
				passwords: rows.map((row: Record<string, unknown>) => ({ ...row, id: Number(row.id) })) as PasswordRow[],
				index: revision > 0 && typeof user?.vault_index === "string" ? { data: user.vault_index, revision } : null,
			};
		});
	}

	/**
	 * Moves the vault index forward as part of a change to the vault, or refuses the change. It locks the account's row
	 * first, so two changes from different devices can not both build on the same revision.
	 */
	private async advanceIndex(transaction: SQL, owner: string, index: VaultIndexUpdate | undefined): Promise<void> {
		const [user] = isSqlite()
			? await transaction`SELECT vault_index_revision AS revision FROM users WHERE username = ${owner}`
			: await transaction`SELECT vault_index_revision AS revision FROM users WHERE username = ${owner} FOR UPDATE`;
		const current = Number(user?.revision ?? 0);

		if (index === undefined) {
			if (current > 0) throw new VaultIndexRequiredError();
			return;
		}
		if (index.revision !== current) throw new VaultIndexChangedError();

		await transaction`UPDATE users SET vault_index = ${index.data}, vault_index_revision = ${current + 1} WHERE username = ${owner}`;
	}

	/** Saves a new vault index on its own, for an account's first index or after the owner accepted the vault as it is. */
	async saveVaultIndex(owner: string, index: VaultIndexUpdate): Promise<void> {
		await this.client.begin((transaction) => this.advanceIndex(transaction, owner, index));
	}

	async passwordOwnedBy(owner: string, passwordId: number): Promise<boolean> {
		const rows = await this.client`
      SELECT password_id FROM passwords WHERE owner = ${owner} AND password_id = ${passwordId} LIMIT 1
    `;

		return rows.length > 0;
	}

	async savePassword(owner: string, input: EncryptedPasswordInput): Promise<void> {
		await this.insertPassword(owner, input);
	}

	async importPasswords(owner: string, inputs: EncryptedPasswordInput[], index?: VaultIndexUpdate): Promise<void> {
		await this.client.begin(async (transaction) => {
			await this.advanceIndex(transaction, owner, index);
			for (const input of inputs) {
				await transaction`
          INSERT INTO passwords (owner, website, username, password, message, folder, favorite, otp, kind, data, created_at, updated_at, password_changed_at)
          VALUES (${owner}, ${input.website}, ${input.username}, ${input.password}, ${input.message}, ${input.folder ?? ""}, ${input.favorite ?? ""}, ${input.otp ?? ""}, ${input.kind ?? ""}, ${input.data ?? ""}, ${stamps(input).created}, ${stamps(input).updated}, ${stamps(input).passwordChanged})
        `;
			}
		});
	}

	async insertPassword(owner: string, input: EncryptedPasswordInput, index?: VaultIndexUpdate): Promise<number> {
		return this.client.begin(async (transaction) => {
			await this.advanceIndex(transaction, owner, index);
			if (isMysql()) {
				await transaction`
          INSERT INTO passwords (owner, website, username, password, message, folder, favorite, otp, kind, data, created_at, updated_at, password_changed_at)
          VALUES (${owner}, ${input.website}, ${input.username}, ${input.password}, ${input.message}, ${input.folder ?? ""}, ${input.favorite ?? ""}, ${input.otp ?? ""}, ${input.kind ?? ""}, ${input.data ?? ""}, ${stamps(input).created}, ${stamps(input).updated}, ${stamps(input).passwordChanged})
        `;
				const [row] = await transaction`SELECT LAST_INSERT_ID() AS id`;
				return Number(row.id);
			}

			const [row] = await transaction`
        INSERT INTO passwords (owner, website, username, password, message, folder, favorite, otp, kind, data, created_at, updated_at, password_changed_at)
        VALUES (${owner}, ${input.website}, ${input.username}, ${input.password}, ${input.message}, ${input.folder ?? ""}, ${input.favorite ?? ""}, ${input.otp ?? ""}, ${input.kind ?? ""}, ${input.data ?? ""}, ${stamps(input).created}, ${stamps(input).updated}, ${stamps(input).passwordChanged})
        RETURNING password_id AS id
      `;
			return Number(row.id);
		});
	}

	async getPassword(owner: string, passwordId: number): Promise<PasswordRow | null> {
		const rows = await this.client`
      SELECT password_id AS id, website, username, password, message, folder, favorite, otp, kind, COALESCE(data, '') AS data, created_at, updated_at, password_changed_at
      FROM passwords
      WHERE owner = ${owner} AND password_id = ${passwordId}
    `;

		return rows[0] ? { ...(rows[0] as PasswordRow), id: Number(rows[0].id) } : null;
	}

	/**
	 * Changes some fields of several items. With times, as clients that keep a vault index send them, they are stored
	 * as given. Without, the item counts as changed now.
	 */
	async patchPasswords(
		owner: string,
		updates: { id: number; fields: Partial<Record<Exclude<keyof EncryptedPasswordInput, "times">, string>>; times?: EntryTimes | undefined }[],
		index?: VaultIndexUpdate,
	): Promise<boolean> {
		const now = Date.now();
		try {
			await this.client.begin(async (transaction) => {
				await this.advanceIndex(transaction, owner, index);
				for (const { id, fields, times } of updates) {
					const owned = await transaction`SELECT password_id FROM passwords WHERE owner = ${owner} AND password_id = ${id}`;
					if (owned.length === 0) throw new VaultChangedError();

					const changed = fields.password !== undefined || fields.data !== undefined ? now : null;
					await transaction`
            UPDATE passwords SET
              website = COALESCE(${fields.website ?? null}, website),
              username = COALESCE(${fields.username ?? null}, username),
              password = COALESCE(${fields.password ?? null}, password),
              message = COALESCE(${fields.message ?? null}, message),
              folder = COALESCE(${fields.folder ?? null}, folder),
              favorite = COALESCE(${fields.favorite ?? null}, favorite),
              otp = COALESCE(${fields.otp ?? null}, otp),
              kind = COALESCE(${fields.kind ?? null}, kind),
              data = COALESCE(${fields.data ?? null}, data),
              created_at = COALESCE(${times?.created ?? null}, created_at),
              updated_at = ${times?.updated ?? now},
              password_changed_at = COALESCE(${times?.passwordChanged ?? changed}, password_changed_at)
            WHERE owner = ${owner} AND password_id = ${id}
          `;
				}
			});
		} catch (error) {
			if (error instanceof VaultChangedError) return false;
			throw error;
		}

		return true;
	}

	async editPassword(owner: string, passwordId: number, input: EncryptedPasswordInput, index?: VaultIndexUpdate): Promise<void> {
		const changed = Date.now();
		await this.client.begin(async (transaction) => {
			await this.advanceIndex(transaction, owner, index);
			await transaction`
        UPDATE passwords
        SET website = ${input.website}, username = ${input.username}, password = ${input.password}, message = ${input.message},
          folder = COALESCE(${input.folder ?? null}, folder), favorite = COALESCE(${input.favorite ?? null}, favorite), otp = COALESCE(${input.otp ?? null}, otp),
          kind = COALESCE(${input.kind ?? null}, kind), data = COALESCE(${input.data ?? null}, data),
          created_at = COALESCE(${input.times?.created ?? null}, created_at),
          updated_at = ${input.times?.updated ?? changed}, password_changed_at = ${input.times?.passwordChanged ?? changed}
        WHERE password_id = ${passwordId} AND owner = ${owner}
      `;
		});
	}

	async deletePassword(owner: string, passwordId: number, index?: VaultIndexUpdate): Promise<void> {
		await this.client.begin(async (transaction) => {
			await this.advanceIndex(transaction, owner, index);
			await transaction`DELETE FROM passwords WHERE password_id = ${passwordId} AND owner = ${owner}`;
		});
	}

	async deletePasswords(owner: string, index?: VaultIndexUpdate): Promise<void> {
		await this.client.begin(async (transaction) => {
			await this.advanceIndex(transaction, owner, index);
			await transaction`DELETE FROM passwords WHERE owner = ${owner}`;
		});
	}

	async changeMasterPassword(
		username: string,
		password: string,
		kdf: string,
		passwords: EncryptedPasswordUpdate[],
		sharing?: { secrets: string; state: string | null },
		index?: VaultIndexUpdate,
	): Promise<"changed" | "vault-changed" | "items-need-update" | "sharing-needs-update"> {
		const submittedIds = passwords.map((entry) => entry.id);

		try {
			await this.client.begin(async (transaction) => {
				const ownedIds = async () => {
					const rows = isSqlite()
						? await transaction`SELECT password_id FROM passwords WHERE owner = ${username}`
						: await transaction`SELECT password_id FROM passwords WHERE owner = ${username} FOR UPDATE`;

					return rows.map((row: { password_id: number | bigint }) => Number(row.password_id));
				};

				await this.advanceIndex(transaction, username, index);
				if (!sameIds(await ownedIds(), submittedIds)) throw new VaultChangedError();

				for (const entry of passwords) {
					if (entry.kind === undefined || entry.data === undefined) {
						const [stored] = await transaction`SELECT kind, COALESCE(data, '') AS data FROM passwords WHERE password_id = ${entry.id} AND owner = ${username}`;
						if (stored && (stored.kind !== "" || stored.data !== "")) throw new ItemsNeedUpdateError();

						await transaction`
              UPDATE passwords
              SET website = ${entry.website}, username = ${entry.username}, password = ${entry.password}, message = ${entry.message},
                folder = ${entry.folder}, favorite = ${entry.favorite}, otp = ${entry.otp}
              WHERE password_id = ${entry.id} AND owner = ${username}
            `;
						continue;
					}

					await transaction`
            UPDATE passwords
            SET website = ${entry.website}, username = ${entry.username}, password = ${entry.password}, message = ${entry.message},
              folder = ${entry.folder}, favorite = ${entry.favorite}, otp = ${entry.otp}, kind = ${entry.kind}, data = ${entry.data}
            WHERE password_id = ${entry.id} AND owner = ${username}
          `;
				}

				await transaction`UPDATE users SET password = ${password}, kdf = ${kdf} WHERE username = ${username}`;

				const [identity] = await transaction`SELECT state FROM sharing_identities WHERE username = ${username}`;
				if (identity) {
					if (!sharing || (identity.state !== null && sharing.state === null)) throw new SharingNeedsUpdateError();
					await transaction`UPDATE sharing_identities SET secrets = ${sharing.secrets}, state = ${sharing.state} WHERE username = ${username}`;
				}

				if (!sameIds(await ownedIds(), submittedIds)) throw new VaultChangedError();
			});
		} catch (error) {
			if (error instanceof VaultChangedError) return "vault-changed";
			if (error instanceof ItemsNeedUpdateError) return "items-need-update";
			if (error instanceof SharingNeedsUpdateError) return "sharing-needs-update";
			throw error;
		}

		return "changed";
	}

	async webauthnCredentials(owner: string): Promise<WebauthnCredentialRow[]> {
		const rows = await this.client`SELECT * FROM webauthn_credentials WHERE owner = ${owner} ORDER BY created, name`;

		return rows.map((row: WebauthnCredentialRow) => ({
			...row,
			sign_count: Number(row.sign_count),
			created: dateOnly(row.created) ?? "",
			last_used: dateOnly(row.last_used),
		}));
	}

	async hasWebauthnCredentials(owner: string): Promise<boolean> {
		const rows = await this.client`SELECT credential_hash FROM webauthn_credentials WHERE owner = ${owner} LIMIT 1`;

		return rows.length > 0;
	}

	async addWebauthnCredential(
		owner: string,
		credential: { hash: string; id: string; publicKey: string; signCount: number; transports: string; name: string },
	): Promise<boolean> {
		try {
			await this.client`
        INSERT INTO webauthn_credentials (credential_hash, owner, credential_id, public_key, sign_count, transports, name)
        VALUES (${credential.hash}, ${owner}, ${credential.id}, ${credential.publicKey}, ${credential.signCount}, ${credential.transports}, ${credential.name})
      `;
			return true;
		} catch {
			return false;
		}
	}

	async useWebauthnCredential(owner: string, hash: string, signCount: number, date: string): Promise<void> {
		await this.client`UPDATE webauthn_credentials SET sign_count = ${signCount}, last_used = ${date} WHERE owner = ${owner} AND credential_hash = ${hash}`;
	}

	async renameWebauthnCredential(owner: string, hash: string, name: string): Promise<boolean> {
		const rows = await this.client`SELECT credential_hash FROM webauthn_credentials WHERE owner = ${owner} AND credential_hash = ${hash}`;
		if (rows.length === 0) return false;

		await this.client`UPDATE webauthn_credentials SET name = ${name} WHERE owner = ${owner} AND credential_hash = ${hash}`;
		return true;
	}

	async deleteWebauthnCredential(owner: string, hash: string): Promise<boolean> {
		const rows = await this.client`SELECT credential_hash FROM webauthn_credentials WHERE owner = ${owner} AND credential_hash = ${hash}`;
		if (rows.length === 0) return false;

		await this.client`DELETE FROM webauthn_credentials WHERE owner = ${owner} AND credential_hash = ${hash}`;
		return true;
	}

	async setting(name: string, create: () => string): Promise<string> {
		const cached = this.settings.get(name);
		if (cached) return cached;

		const [existing] = await this.client`SELECT value FROM settings WHERE name = ${name}`;
		if (!existing) await this.client`INSERT INTO settings (name, value) VALUES (${name}, ${create()})`.catch(() => undefined);

		const [row] = await this.client`SELECT value FROM settings WHERE name = ${name}`;
		if (!row) throw new Error(`Setting ${name} could not be stored`);
		this.settings.set(name, String(row.value));
		return String(row.value);
	}

	async consumeBackupCodes(username: string, before: string, after: string | null): Promise<boolean> {
		const result = await this.client`UPDATE users SET backup_codes = ${after} WHERE username = ${username} AND backup_codes = ${before}`;
		return result.count === 1;
	}

	async updateBackupCodes(username: string, codes: string | null): Promise<void> {
		await this.client`UPDATE users SET backup_codes = ${codes} WHERE username = ${username}`;
	}

	async deleteAccount(username: string): Promise<void> {
		await this.client.begin(async (transaction) => {
			await transaction`DELETE FROM webauthn_credentials WHERE owner = ${username}`;
			await transaction`DELETE FROM passwords WHERE owner = ${username}`;
			await this.sharing.removeUser(transaction, username);
			await transaction`DELETE FROM users WHERE username = ${username}`;
		});
	}

	async enableTwoFactor(username: string, secret: string, backupCodes: string): Promise<void> {
		if (isMysql()) {
			await this.client.unsafe("UPDATE users SET `2fa_secret` = ?, backup_codes = ? WHERE username = ?", [secret, backupCodes, username]);
			return;
		}

		if (isSqlite()) {
			await this.client.unsafe('UPDATE users SET "2fa_secret" = ?, backup_codes = ? WHERE username = ?', [secret, backupCodes, username]);
			return;
		}

		await this.client.unsafe('UPDATE users SET "2fa_secret" = $1, backup_codes = $2 WHERE username = $3', [secret, backupCodes, username]);
	}

	async disableTwoFactor(username: string): Promise<void> {
		if (isMysql()) {
			await this.client.unsafe("UPDATE users SET `2fa_secret` = NULL WHERE username = ?", [username]);
			return;
		}

		if (isSqlite()) {
			await this.client.unsafe('UPDATE users SET "2fa_secret" = NULL WHERE username = ?', [username]);
			return;
		}

		await this.client.unsafe('UPDATE users SET "2fa_secret" = NULL WHERE username = $1', [username]);
	}

	async updateYubiKeys(username: string, yubicoOtp: string | null, backupCodes?: string): Promise<void> {
		if (backupCodes === undefined) {
			await this.client`UPDATE users SET yubico_otp = ${yubicoOtp} WHERE username = ${username}`;
			return;
		}

		await this.client`
      UPDATE users SET yubico_otp = ${yubicoOtp}, backup_codes = ${backupCodes} WHERE username = ${username}
    `;
	}

	async usernamesForEmail(email: string): Promise<string[]> {
		const rows = await this.client`SELECT username FROM users WHERE email = ${email}`;

		return rows.map((row: Record<string, unknown>) => String(row.username));
	}

	async findLicense(license: string): Promise<LicenseRow | null> {
		const rows = await this.client`SELECT * FROM licenses WHERE license = ${license} LIMIT 1`;
		const row = rows[0] as LicenseRow | undefined;

		if (!row) return null;

		return {
			...row,
			duration: Number(row.duration),
			created: dateOnly(row.created) ?? "",
			used: dateOnly(row.used),
		};
	}

	async redeemLicense(username: string, license: string, maxPasswords: number, currentDate: string): Promise<string | null> {
		return this.client.begin(async (transaction) => {
			const claimed = await transaction`
        UPDATE licenses SET used = ${currentDate}, linked = ${username} WHERE license = ${license} AND linked IS NULL
      `;
			if (claimed.count === 0) return null;

			const [licenseRow] = await transaction`SELECT duration FROM licenses WHERE license = ${license}`;
			const [userRow] = await transaction`SELECT premium_expires FROM users WHERE username = ${username}`;
			const activeUntil = dateOnly(userRow?.premium_expires);
			const start = activeUntil !== null && activeUntil > currentDate ? activeUntil : currentDate;
			const premiumExpires = addDays(start, Number(licenseRow?.duration ?? 0));

			await transaction`
        UPDATE users
        SET max_passwords = ${maxPasswords}, premium_expires = ${premiumExpires}
        WHERE username = ${username}
      `;

			return premiumExpires;
		});
	}

	async expirePremiumAccounts(maxPasswords: number, today: string): Promise<void> {
		await this.client`
      UPDATE users
      SET max_passwords = ${maxPasswords}, premium_expires = NULL
      WHERE premium_expires IS NOT NULL AND premium_expires < ${today}
    `;
	}

	async report(): Promise<ReportRow[]> {
		const rows = await this.client`
      SELECT created AS date, COUNT(created) AS newcomers FROM users GROUP BY created ORDER BY created
    `;

		return rows.map((row: Record<string, unknown>) => ({
			date: dateOnly(row.date) ?? "",
			newcomers: Number(row.newcomers),
		}));
	}

	async activeUserCount(since: string): Promise<number> {
		const rows = await this.client`SELECT COUNT(accessed) AS amount FROM users WHERE accessed >= ${since}`;

		return Number(rows[0]?.amount ?? 0);
	}

	async adminAccountStats(): Promise<AdminAccountStats> {
		const [accounts, passwords, premiumAccounts, upgradedAccounts] = await Promise.all([
			this.client`SELECT COUNT(*) AS amount FROM users`,
			this.client`SELECT COUNT(*) AS amount FROM passwords`,
			this.client`SELECT COUNT(*) AS amount FROM users WHERE premium_expires IS NOT NULL`,
			this.client`SELECT COUNT(*) AS amount FROM users WHERE kdf IS NOT NULL`,
		]);

		return {
			accounts: Number(accounts[0]?.amount ?? 0),
			passwords: Number(passwords[0]?.amount ?? 0),
			premiumAccounts: Number(premiumAccounts[0]?.amount ?? 0),
			upgradedAccounts: Number(upgradedAccounts[0]?.amount ?? 0),
		};
	}

	async adminSharingStats(): Promise<AdminSharingStats> {
		const [identities, folders, members, invitations, items] = await Promise.all([
			this.client`SELECT COUNT(*) AS amount FROM sharing_identities`,
			this.client`SELECT COUNT(*) AS amount FROM shared_folders`,
			this.client`SELECT COUNT(*) AS amount FROM folder_members WHERE accepted = 1 AND role <> 'owner'`,
			this.client`SELECT COUNT(*) AS amount FROM folder_members WHERE accepted = 0`,
			this.client`SELECT COUNT(*) AS amount FROM shared_items`,
		]);
		const amount = (rows: Record<string, unknown>[]) => Number(rows[0]?.amount ?? 0);

		return { identities: amount(identities), folders: amount(folders), members: amount(members), invitations: amount(invitations), items: amount(items) };
	}

	async adminAccountCount(search: string): Promise<number> {
		const pattern = `%${search}%`;
		const rows = search
			? await this.client`SELECT COUNT(*) AS amount FROM users WHERE username LIKE ${pattern} OR email LIKE ${pattern}`
			: await this.client`SELECT COUNT(*) AS amount FROM users`;

		return Number(rows[0]?.amount ?? 0);
	}

	async adminAccounts(search: string, limit = 25, offset = 0): Promise<AdminAccountRow[]> {
		const pattern = `%${search}%`;
		const rows = search
			? await this.client`
          SELECT u.*,
            (SELECT COUNT(*) FROM passwords p WHERE p.owner = u.username) AS passwords,
            (SELECT COUNT(*) FROM webauthn_credentials w WHERE w.owner = u.username) AS security_keys,
            (SELECT COUNT(*) FROM shared_folders f WHERE f.owner = u.username) AS shared_folders
          FROM users u
          WHERE u.username LIKE ${pattern} OR u.email LIKE ${pattern}
          ORDER BY u.user_id DESC
          LIMIT ${limit} OFFSET ${offset}
        `
			: await this.client`
          SELECT u.*,
            (SELECT COUNT(*) FROM passwords p WHERE p.owner = u.username) AS passwords,
            (SELECT COUNT(*) FROM webauthn_credentials w WHERE w.owner = u.username) AS security_keys,
            (SELECT COUNT(*) FROM shared_folders f WHERE f.owner = u.username) AS shared_folders
          FROM users u
          ORDER BY u.user_id DESC
          LIMIT ${limit} OFFSET ${offset}
        `;
		const listed = (value: unknown) => (typeof value === "string" ? value.split(";").filter(Boolean).length : 0);

		return rows.map((row: Record<string, unknown>) => ({
			user_id: Number(row.user_id),
			username: String(row.username),
			email: String(row.email),
			created: dateOnly(row.created) ?? "",
			accessed: dateOnly(row.accessed) ?? "",
			passwords: Number(row.passwords),
			max_passwords: Number(row.max_passwords),
			premium_expires: dateOnly(row.premium_expires),
			upgraded: row.kdf !== null && row.kdf !== undefined,
			totp: typeof row["2fa_secret"] === "string" && row["2fa_secret"] !== "",
			yubikeys: listed(row.yubico_otp),
			security_keys: Number(row.security_keys),
			backup_codes: listed(row.backup_codes),
			shared_folders: Number(row.shared_folders),
		}));
	}

	async adminUpdateAccount(username: string, email: string | null, maxPasswords: number, disableTwoFactor: boolean, disablePremium: boolean): Promise<void> {
		await this.client.begin(async (transaction) => {
			if (email === null) {
				await transaction`UPDATE users SET max_passwords = ${maxPasswords} WHERE username = ${username}`;
			} else {
				await transaction`
          UPDATE users SET email = ${email}, max_passwords = ${maxPasswords} WHERE username = ${username}
        `;
			}

			if (disablePremium) {
				await transaction`
          UPDATE users SET premium_expires = NULL, max_passwords = ${config.account.maxPasswords}
          WHERE username = ${username}
        `;
			}
		});

		if (disableTwoFactor) {
			await this.client`DELETE FROM webauthn_credentials WHERE owner = ${username}`;
			if (isMysql()) {
				await this.client.unsafe("UPDATE users SET `2fa_secret` = NULL, yubico_otp = NULL, backup_codes = NULL WHERE username = ?", [username]);
			} else if (isSqlite()) {
				await this.client.unsafe('UPDATE users SET "2fa_secret" = NULL, yubico_otp = NULL, backup_codes = NULL WHERE username = ?', [username]);
			} else {
				await this.client.unsafe('UPDATE users SET "2fa_secret" = NULL, yubico_otp = NULL, backup_codes = NULL WHERE username = $1', [username]);
			}
		}
	}

	async adminLicenseStats(): Promise<AdminLicenseStats> {
		const [licenses, unusedLicenses] = await Promise.all([
			this.client`SELECT COUNT(*) AS amount FROM licenses`,
			this.client`SELECT COUNT(*) AS amount FROM licenses WHERE linked IS NULL`,
		]);

		return {
			licenses: Number(licenses[0]?.amount ?? 0),
			unusedLicenses: Number(unusedLicenses[0]?.amount ?? 0),
		};
	}

	async adminLicenseCount(search: string): Promise<number> {
		const pattern = `%${search}%`;
		const rows = search
			? await this.client`SELECT COUNT(*) AS amount FROM licenses WHERE license LIKE ${pattern} OR linked LIKE ${pattern}`
			: await this.client`SELECT COUNT(*) AS amount FROM licenses`;

		return Number(rows[0]?.amount ?? 0);
	}

	async adminLicenses(search: string, limit = 25, offset = 0): Promise<LicenseRow[]> {
		const pattern = `%${search}%`;
		const rows = search
			? await this.client`
          SELECT * FROM licenses WHERE license LIKE ${pattern} OR linked LIKE ${pattern}
          ORDER BY created DESC, license ASC LIMIT ${limit} OFFSET ${offset}
        `
			: await this.client`SELECT * FROM licenses ORDER BY created DESC, license ASC LIMIT ${limit} OFFSET ${offset}`;

		return rows.map((row: Record<string, unknown>) => ({
			...row,
			duration: Number(row.duration),
			created: dateOnly(row.created) ?? "",
			used: dateOnly(row.used),
		})) as LicenseRow[];
	}

	async createLicenses(licenses: string[], duration: number): Promise<void> {
		await this.client.begin(async (transaction) => {
			for (const license of licenses) {
				await transaction`INSERT INTO licenses (license, duration) VALUES (${license}, ${duration})`;
			}
		});
	}

	async deleteLicense(license: string): Promise<void> {
		await this.client`DELETE FROM licenses WHERE license = ${license}`;
	}
}
