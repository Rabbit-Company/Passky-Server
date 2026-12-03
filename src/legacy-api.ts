import { statfs } from "node:fs/promises";
import { freemem, loadavg, totalmem } from "node:os";
import { Algorithm, RateLimiter } from "@rabbit-company/web-middleware/rate-limit";

import { Cache } from "./cache.ts";
import { config, type LegacyAction } from "./config.ts";
import { VaultIndexRequiredError, type Database } from "./database.ts";
import { legacyResponse, type LegacyResponse } from "./errors.ts";
import { sendUsernameReminder } from "./mail.ts";
import type { Maintenance } from "./maintenance.ts";
import { SecondFactorGuard } from "./second-factor-guard.ts";
import { apiActionCounter } from "./metrics.ts";
import {
	anonymizeIp,
	createTwoFactorSecret,
	generateBackupCodes,
	hashClientPassword,
	isClientHashValid,
	isEmailValid,
	isEncryptedFieldValid,
	isKdfValid,
	isUsernameValid,
	passwordNeedsRehash,
	verifyClientPassword,
	verifySecondFactor,
	verifyYubiOtp,
} from "./security.ts";
import { today } from "./time.ts";
import type { TokenStore } from "./tokens.ts";
import type { EncryptedPasswordInput, EncryptedPasswordUpdate, PasswordRow, UserRow } from "./types.ts";

export interface LegacyRequest {
	action: string;
	username: string | null;
	password: string | null;
	fields: URLSearchParams;
	rawBody: string;
	clientIp: string;
	onAuthenticated?: (username: string) => void;
}

export interface LegacyApiOptions {
	limiterEnabled?: boolean;
	limiterWindows?: Partial<Record<LegacyAction, number>>;
	reportsEnabled?: boolean;
	statsEnabled?: boolean;
}

const supportedActions = new Set<LegacyAction>([
	"getInfo",
	"getStats",
	"getToken",
	"createAccount",
	"getPasswords",
	"savePassword",
	"importPasswords",
	"editPassword",
	"deletePassword",
	"deletePasswords",
	"deleteAccount",
	"forgotUsername",
	"enable2fa",
	"disable2fa",
	"addYubiKey",
	"removeYubiKey",
	"upgradeAccount",
	"getReport",
	"getKdf",
	"changeMasterPassword",
]);

const requiredFields: Record<LegacyAction, string[]> = {
	getInfo: [],
	getStats: [],
	getToken: ["auth", "otp"],
	createAccount: ["auth", "email"],
	getPasswords: ["auth"],
	savePassword: ["auth", "website", "username", "password", "message"],
	importPasswords: ["auth", "rawBody"],
	editPassword: ["auth", "password_id", "website", "username", "password", "message"],
	deletePassword: ["auth", "password_id"],
	deletePasswords: ["auth"],
	deleteAccount: ["auth"],
	forgotUsername: ["email"],
	enable2fa: ["auth"],
	disable2fa: ["auth"],
	addYubiKey: ["auth", "id"],
	removeYubiKey: ["auth", "id"],
	upgradeAccount: ["auth", "license"],
	getReport: [],
	getKdf: ["username"],
	changeMasterPassword: ["auth", "otp", "new_password", "kdf", "passwords"],
};

function normalizePasswords(passwords: PasswordRow[]): Array<Record<string, unknown>> {
	return passwords.map(({ created_at: _created, updated_at: _updated, password_changed_at: _changed, ...password }) => ({
		...password,
		id: Number(password.id),
	}));
}

interface ServerCounts {
	users: number;
	passwords: number;
}

function countCacheMilliseconds(): number {
	return config.database.cacheMode >= 2 ? 12 * 60 * 60 * 1_000 : 60 * 1_000;
}

function parsePasswordId(value: string | null): number | null {
	return value !== null && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

export class LegacyApi {
	private readonly limiters = new Map<LegacyAction, RateLimiter>();
	private cachedCounts: {
		expiresAt: number;
		value: Promise<ServerCounts>;
	} | null = null;
	private readonly limiterEnabled: boolean;
	private readonly reportsEnabled: boolean;
	private readonly statsEnabled: boolean;

	constructor(
		private readonly database: Database,
		private readonly maintenance: Maintenance,
		private readonly tokens: TokenStore,
		options: LegacyApiOptions = {},
		private readonly secondFactors = new SecondFactorGuard(new Cache()),
	) {
		this.limiterEnabled = options.limiterEnabled ?? config.limiter.enabled;
		this.reportsEnabled = options.reportsEnabled ?? config.reports.enabled;
		this.statsEnabled = options.statsEnabled ?? config.stats.enabled;

		const windows = {
			...config.limiter.windows,
			...options.limiterWindows,
		};

		for (const [action, seconds] of Object.entries(windows)) {
			if (seconds > 0) {
				this.limiters.set(
					action as LegacyAction,
					new RateLimiter({
						algorithm: Algorithm.SLIDING_WINDOW,
						max: 1,
						window: seconds * 1_000,
					}),
				);
			}
		}
	}

	close(): void {
		this.tokens.close();
		for (const limiter of this.limiters.values()) limiter.clear();
	}

	async handle(request: LegacyRequest): Promise<LegacyResponse> {
		if (!supportedActions.has(request.action as LegacyAction)) return legacyResponse(401);

		const action = request.action as LegacyAction;

		if (!this.hasRequiredArguments(action, request)) return this.observe(action, legacyResponse(403));

		if (this.limiterEnabled) {
			const limiter = this.limiters.get(action);
			const identifier = anonymizeIp(request.clientIp, today());

			if (limiter?.check(action, identifier).limited) return this.observe(action, legacyResponse(429));
		}

		try {
			const response = await this.dispatch(action, request);

			return this.observe(action, response);
		} catch {
			return this.observe(action, legacyResponse(505));
		}
	}

	private observe(action: LegacyAction, response: LegacyResponse): LegacyResponse {
		apiActionCounter.inc(1, { action, error: String(response.error) });

		return response;
	}

	private hasRequiredArguments(action: LegacyAction, request: LegacyRequest): boolean {
		return requiredFields[action].every((name) => {
			if (name === "auth") return request.username !== null && request.password !== null;
			if (name === "rawBody") return request.rawBody !== null;

			return request.fields.has(name);
		});
	}

	private async dispatch(action: LegacyAction, request: LegacyRequest): Promise<LegacyResponse> {
		try {
			return await this.run(action, request);
		} catch (error) {
			if (error instanceof VaultIndexRequiredError) return legacyResponse(37);
			throw error;
		}
	}

	private async run(action: LegacyAction, request: LegacyRequest): Promise<LegacyResponse> {
		switch (action) {
			case "getInfo":
				return this.getInfo();
			case "getStats":
				return this.getStats();
			case "getToken":
				return this.getToken(request);
			case "createAccount":
				return this.createAccount(request);
			case "getPasswords":
				return this.getPasswords(request);
			case "savePassword":
				return this.savePassword(request);
			case "importPasswords":
				return this.importPasswords(request);
			case "editPassword":
				return this.editPassword(request);
			case "deletePassword":
				return this.deletePassword(request);
			case "deletePasswords":
				return this.deletePasswords(request);
			case "deleteAccount":
				return this.deleteAccount(request);
			case "forgotUsername":
				return this.forgotUsername(request);
			case "enable2fa":
				return this.enableTwoFactor(request);
			case "disable2fa":
				return this.disableTwoFactor(request);
			case "addYubiKey":
				return this.addYubiKey(request);
			case "removeYubiKey":
				return this.removeYubiKey(request);
			case "upgradeAccount":
				return this.upgradeAccount(request);
			case "getReport":
				return this.getReport();
			case "getKdf":
				return this.getKdf(request);
			case "changeMasterPassword":
				return this.changeMasterPassword(request);
		}
	}

	private serverCounts(): Promise<ServerCounts> {
		if (this.cachedCounts && this.cachedCounts.expiresAt > Date.now()) return this.cachedCounts.value;

		const value = Promise.all([this.database.userCount(), this.database.passwordCount()]).then(([users, passwords]) => ({ users, passwords }));

		this.cachedCounts = {
			expiresAt: Date.now() + countCacheMilliseconds(),
			value,
		};
		value.catch(() => {
			this.cachedCounts = null;
		});

		return value;
	}

	private async getInfo(): Promise<LegacyResponse> {
		const { users, passwords } = await this.serverCounts();

		return legacyResponse(0, {
			version: config.version,
			users,
			maxUsers: config.account.maxAccounts,
			passwords,
			maxPasswords: config.account.maxPasswords,
			location: config.location,
			hashingCost: config.argon2.timeCost,
			hashingAlgorithm: "argon2id",
			hashingMemoryCost: config.argon2.memoryCost,
		});
	}

	private async getStats(): Promise<LegacyResponse> {
		if (!this.statsEnabled) return legacyResponse(33);

		const filesystem = await statfs(process.cwd());
		const diskTotal = Number(filesystem.blocks) * Number(filesystem.bsize);
		const diskFree = Number(filesystem.bavail) * Number(filesystem.bsize);
		const memoryTotal = totalmem();

		return legacyResponse(0, {
			cpu: loadavg()[0] ?? 0,
			cores: config.cores,
			memoryUsed: Math.round((memoryTotal - freemem()) / 1_024),
			memoryTotal: Math.round(memoryTotal / 1_024),
			diskUsed: diskTotal - diskFree,
			diskTotal,
		});
	}

	private async createAccount(request: LegacyRequest): Promise<LegacyResponse> {
		const usernameInput = request.username ?? "";
		const password = request.password ?? "";
		const emailInput = request.fields.get("email") ?? "";
		const kdf = request.fields.get("kdf");

		if (config.account.maxAccounts > 0 && (await this.database.userCount()) >= config.account.maxAccounts) {
			return legacyResponse(15);
		}
		if (!isUsernameValid(usernameInput)) return legacyResponse(12);
		if (!isEmailValid(emailInput)) return legacyResponse(6);
		if (!isClientHashValid(password)) return legacyResponse(5);
		if (kdf !== null && !isKdfValid(kdf)) return legacyResponse(35);

		const username = usernameInput.toLowerCase();
		const email = emailInput.toLowerCase();

		if (await this.database.usernameTaken(username)) return legacyResponse(4);

		const registration = await this.database.registerUser(
			username,
			email,
			await hashClientPassword(password),
			config.account.maxPasswords,
			kdf,
			config.account.maxAccounts,
		);
		if (registration === "full") return legacyResponse(15);
		if (registration === "taken") return legacyResponse(4);

		return legacyResponse(0);
	}

	private async getToken(request: LegacyRequest): Promise<LegacyResponse> {
		const usernameInput = request.username ?? "";
		const password = request.password ?? "";

		if (!isUsernameValid(usernameInput)) return legacyResponse(12);
		if (!isClientHashValid(password)) return legacyResponse(5);

		const username = usernameInput.toLowerCase();
		const user = await this.database.findUser(username);

		if (!user) return legacyResponse(1);
		if (!(await verifyClientPassword(password, user.password))) return legacyResponse(2);
		const refused = await this.secondFactor(user, request.fields.get("otp"));
		if (refused) return refused;

		if (passwordNeedsRehash(user.password)) {
			await this.database.updateUserPassword(username, await hashClientPassword(password));
		}

		const token = await this.tokens.issue(username, request.clientIp);
		request.onAuthenticated?.(username);

		const currentDate = today();
		if (user.accessed !== currentDate) await this.database.updateLastAccess(username, currentDate);

		const passwords = normalizePasswords(await this.database.getPasswords(username));
		const data: Record<string, unknown> = {
			token,
			kdf: user.kdf,
			auth: user["2fa_secret"] !== null,
			yubico: user.yubico_otp,
			max_passwords: Number(user.max_passwords),
			premium_expires: user.premium_expires,
		};

		if (passwords.length === 0) return legacyResponse(8, data);

		data.passwords = passwords;
		return legacyResponse(0, data);
	}

	private async getPasswords(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const passwords = normalizePasswords(await this.database.getPasswords(auth));

		return passwords.length === 0 ? legacyResponse(8) : legacyResponse(0, { passwords });
	}

	private async savePassword(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const input = this.passwordInput(request.fields);
		const inputError = this.validatePasswordInput(input);
		if (inputError) return inputError;

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);

		if (Number(user.max_passwords) >= 0) {
			const count = await this.database.userPasswordCount(auth);
			if (count >= Number(user.max_passwords)) return legacyResponse(16);
		}

		await this.database.savePassword(auth, input);

		return legacyResponse(0);
	}

	private async importPasswords(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		let parsed: unknown;
		try {
			parsed = JSON.parse(request.rawBody);
		} catch {
			return legacyResponse(14);
		}

		if (!Array.isArray(parsed)) return legacyResponse(14);

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);

		if (Number(user.max_passwords) >= 0) {
			const count = await this.database.userPasswordCount(auth);
			if (count + parsed.length > Number(user.max_passwords)) return legacyResponse(16);
		}

		const valid: EncryptedPasswordInput[] = [];

		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;

			const candidate = item as Record<string, unknown>;
			const input = {
				website: typeof candidate.website === "string" ? candidate.website : "",
				username: typeof candidate.username === "string" ? candidate.username : "",
				password: typeof candidate.password === "string" ? candidate.password : "",
				message: typeof candidate.message === "string" ? candidate.message : "",
				folder: typeof candidate.folder === "string" ? candidate.folder : undefined,
				favorite: typeof candidate.favorite === "string" ? candidate.favorite : undefined,
				otp: typeof candidate.otp === "string" ? candidate.otp : undefined,
				kind: typeof candidate.kind === "string" ? candidate.kind : undefined,
				data: typeof candidate.data === "string" ? candidate.data : undefined,
			};

			if (!this.validatePasswordInput(input)) valid.push(input);
		}

		if (valid.length > 0) await this.database.importPasswords(auth, valid);

		return legacyResponse(0, {
			import_success: valid.length,
			import_error: parsed.length - valid.length,
		});
	}

	private async editPassword(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const input = this.passwordInput(request.fields);
		const inputError = this.validatePasswordInput(input);
		if (inputError) return inputError;

		const passwordId = parsePasswordId(request.fields.get("password_id"));
		if (passwordId === null || !(await this.database.passwordOwnedBy(auth, passwordId))) return legacyResponse(10);

		await this.database.editPassword(auth, passwordId, input);

		return legacyResponse(0);
	}

	private async deletePassword(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const passwordId = parsePasswordId(request.fields.get("password_id"));
		if (passwordId === null || !(await this.database.passwordOwnedBy(auth, passwordId))) return legacyResponse(10);

		await this.database.deletePassword(auth, passwordId);

		return legacyResponse(0);
	}

	private async deletePasswords(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		await this.database.deletePasswords(auth);

		return legacyResponse(0);
	}

	private async deleteAccount(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		await this.database.deleteAccount(auth);
		await this.tokens.revoke(auth);

		return legacyResponse(0);
	}

	private async enableTwoFactor(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);
		if (user["2fa_secret"] !== null) return legacyResponse(26);

		const setup = createTwoFactorSecret(auth);
		await this.database.enableTwoFactor(auth, setup.secret, setup.codes);

		return legacyResponse(0, setup);
	}

	private async disableTwoFactor(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);
		if (user["2fa_secret"] === null) return legacyResponse(27);

		await this.database.disableTwoFactor(auth);

		return legacyResponse(0);
	}

	private async addYubiKey(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const otp = request.fields.get("id") ?? "";
		if (!(await verifyYubiOtp(otp))) return legacyResponse(23);

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);

		const id = otp.slice(0, 12);
		const ids = user.yubico_otp?.split(";").filter(Boolean) ?? [];

		if (ids.length >= 5) return legacyResponse(20);
		if (ids.includes(id)) return legacyResponse(21);

		ids.push(id);
		const yubico = ids.join(";");
		const codes = generateBackupCodes();
		await this.database.updateYubiKeys(auth, yubico, codes);

		return legacyResponse(0, { yubico, codes });
	}

	private async removeYubiKey(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const otp = request.fields.get("id") ?? "";
		if (!(await verifyYubiOtp(otp))) return legacyResponse(23);

		const user = await this.database.findUser(auth);
		if (!user) return legacyResponse(1);

		const id = otp.slice(0, 12);
		const ids = user.yubico_otp?.split(";").filter(Boolean) ?? [];
		if (!ids.includes(id)) return legacyResponse(24);

		const yubico = ids.filter((value) => value !== id).join(";");
		await this.database.updateYubiKeys(auth, yubico);

		return legacyResponse(0, { yubico });
	}

	private async forgotUsername(request: LegacyRequest): Promise<LegacyResponse> {
		if (!config.mail.enabled) return legacyResponse(28);

		const emailInput = request.fields.get("email") ?? "";
		if (!isEmailValid(emailInput)) return legacyResponse(6);

		const email = emailInput.toLowerCase();
		const usernames = await this.database.usernamesForEmail(email);
		if (usernames.length === 0) return legacyResponse(17);

		return (await sendUsernameReminder(email, usernames)) ? legacyResponse(0) : legacyResponse(506);
	}

	private async upgradeAccount(request: LegacyRequest): Promise<LegacyResponse> {
		const auth = await this.authorize(request);
		if (typeof auth !== "string") return auth;

		const licenseKey = request.fields.get("license") ?? "";
		if (licenseKey.length !== 29) return legacyResponse(29);

		const [user, license] = await Promise.all([this.database.findUser(auth), this.database.findLicense(licenseKey)]);

		if (!user) return legacyResponse(1);
		if (!license) return legacyResponse(29);
		if (license.linked !== null) return legacyResponse(30);

		const premiumExpires = await this.database.redeemLicense(auth, licenseKey, config.account.premiumMaxPasswords, today());
		if (premiumExpires === null) return legacyResponse(30);

		return legacyResponse(0, {
			max_passwords: config.account.premiumMaxPasswords,
			premium_expires: premiumExpires,
		});
	}

	private getReport(): LegacyResponse {
		if (!this.reportsEnabled) return legacyResponse(32);

		const report = this.maintenance.getReport();

		return report
			? legacyResponse(0, {
					activeUsers: report.activeUsers,
					results: report.results,
				})
			: legacyResponse(31);
	}

	private async getKdf(request: LegacyRequest): Promise<LegacyResponse> {
		const usernameInput = request.fields.get("username") ?? "";
		if (!isUsernameValid(usernameInput)) return legacyResponse(12);

		const user = await this.database.findUser(usernameInput.toLowerCase());

		return legacyResponse(0, { kdf: user?.kdf ?? null });
	}

	private async changeMasterPassword(request: LegacyRequest): Promise<LegacyResponse> {
		const usernameInput = request.username ?? "";
		const password = request.password ?? "";
		const newPassword = request.fields.get("new_password") ?? "";
		const kdf = request.fields.get("kdf") ?? "";

		if (!isUsernameValid(usernameInput)) return legacyResponse(12);
		if (!isClientHashValid(password) || !isClientHashValid(newPassword)) return legacyResponse(5);
		if (!isKdfValid(kdf)) return legacyResponse(35);

		const passwords = this.parsePasswordUpdates(request.fields.get("passwords") ?? "");
		if (!Array.isArray(passwords)) return passwords;

		const username = usernameInput.toLowerCase();
		const user = await this.database.findUser(username);

		if (!user) return legacyResponse(1);
		if (!(await verifyClientPassword(password, user.password))) return legacyResponse(2);
		const refused = await this.secondFactor(user, request.fields.get("otp"));
		if (refused) return refused;

		await this.tokens.revoke(username);
		request.onAuthenticated?.(username);

		const result = await this.database.changeMasterPassword(username, await hashClientPassword(newPassword), kdf, passwords);
		if (result === "items-need-update" || result === "sharing-needs-update") return legacyResponse(36);

		return result === "changed" ? legacyResponse(0) : legacyResponse(34);
	}

	private parsePasswordUpdates(value: string): EncryptedPasswordUpdate[] | LegacyResponse {
		let parsed: unknown;
		try {
			parsed = JSON.parse(value);
		} catch {
			return legacyResponse(14);
		}

		if (!Array.isArray(parsed)) return legacyResponse(14);

		const updates: EncryptedPasswordUpdate[] = [];

		for (const item of parsed) {
			if (!item || typeof item !== "object") return legacyResponse(14);

			const candidate = item as Record<string, unknown>;
			if (!Number.isSafeInteger(candidate.id) || (candidate.id as number) < 1) return legacyResponse(10);

			if (typeof candidate.folder !== "string" || typeof candidate.favorite !== "string" || typeof candidate.otp !== "string") return legacyResponse(14);

			const update = {
				id: candidate.id as number,
				website: typeof candidate.website === "string" ? candidate.website : "",
				username: typeof candidate.username === "string" ? candidate.username : "",
				password: typeof candidate.password === "string" ? candidate.password : "",
				message: typeof candidate.message === "string" ? candidate.message : "",
				folder: candidate.folder,
				favorite: candidate.favorite,
				otp: candidate.otp,
				kind: typeof candidate.kind === "string" ? candidate.kind : undefined,
				data: typeof candidate.data === "string" ? candidate.data : undefined,
			};

			const inputError = this.validatePasswordInput(update);
			if (inputError) return inputError;

			updates.push(update);
		}

		return updates;
	}

	private async secondFactor(user: UserRow, otp: string | null): Promise<LegacyResponse | null> {
		if (!user["2fa_secret"] && !user.yubico_otp) return (await this.database.hasWebauthnCredentials(user.username)) ? legacyResponse(19) : null;
		if (await this.secondFactors.locked(user.username)) return legacyResponse(429);

		if (!(await verifySecondFactor(otp, user["2fa_secret"], user.yubico_otp))) {
			await this.secondFactors.failed(user.username);
			return legacyResponse(19);
		}
		await this.secondFactors.passed(user.username);
		return null;
	}

	private async authorize(request: LegacyRequest): Promise<string | LegacyResponse> {
		const usernameInput = request.username ?? "";
		const token = request.password ?? "";

		if (!isUsernameValid(usernameInput)) return legacyResponse(1);

		const username = usernameInput.toLowerCase();

		if (!(await this.tokens.verify(username, request.clientIp, token))) return legacyResponse(25);

		request.onAuthenticated?.(username);
		return username;
	}

	private passwordInput(fields: URLSearchParams): EncryptedPasswordInput {
		return {
			website: fields.get("website") ?? "",
			username: fields.get("username") ?? "",
			password: fields.get("password") ?? "",
			message: fields.get("message") ?? "",
			folder: fields.get("folder") ?? undefined,
			favorite: fields.get("favorite") ?? undefined,
			otp: fields.get("otp") ?? undefined,
			kind: fields.get("kind") ?? undefined,
			data: fields.get("data") ?? undefined,
		};
	}

	private validatePasswordInput(input: EncryptedPasswordInput): LegacyResponse | null {
		if (!isEncryptedFieldValid(input.website, 255)) return legacyResponse(300);
		if (!isEncryptedFieldValid(input.username, 255)) return legacyResponse(301);
		if (!isEncryptedFieldValid(input.password, 255)) return legacyResponse(302);
		if (!isEncryptedFieldValid(input.message, 10_000)) return legacyResponse(303);
		if (!isOptionalFieldValid(input.folder, 255)) return legacyResponse(304);
		if (!isOptionalFieldValid(input.favorite, 255)) return legacyResponse(305);
		if (!isOptionalFieldValid(input.otp, 1_024)) return legacyResponse(306);
		if (!isOptionalFieldValid(input.kind, 255)) return legacyResponse(307);
		if (!isOptionalFieldValid(input.data, 70_000)) return legacyResponse(308);

		return null;
	}
}

function isOptionalFieldValid(value: string | undefined, maximum: number): boolean {
	return value === undefined || value === "" || isEncryptedFieldValid(value, maximum);
}
