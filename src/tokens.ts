import { Cache } from "./cache.ts";
import { anonymizeIp, constantTimeEqual, generateToken } from "./security.ts";
import { today } from "./time.ts";

const TOKEN_TTL_SECONDS = 3_600;

export class TokenStore {
	private readonly cache: Cache;
	private readonly ownsCache: boolean;

	constructor(cache?: Cache) {
		this.cache = cache ?? new Cache();
		this.ownsCache = cache === undefined;
	}

	private member(key: string) {
		return { id: key, kind: "legacy" as const, primary: key, keys: [key], created: Date.now() };
	}

	async issue(username: string, clientIp: string): Promise<string> {
		const key = this.key(username, clientIp);
		let existing: string | null;
		try {
			existing = await this.cache.sharedGet(key);
		} catch {
			const token = (await this.cache.get(key)) ?? generateToken();
			this.cache.reserveLocalAccountSession(username, this.member(key), [{ key, value: token, ttl: TOKEN_TTL_SECONDS }]);
			return token;
		}
		const token = existing ?? generateToken();
		await this.cache.reserveAccountSession(username, this.member(key), [{ key, value: token, ttl: TOKEN_TTL_SECONDS }]);
		return token;
	}

	async verify(username: string, clientIp: string, token: string): Promise<boolean> {
		if (token.length !== 64) return false;

		let stored: string | null;
		try {
			stored = await this.cache.sharedGet(this.key(username, clientIp));
		} catch {
			stored = await this.cache.get(this.key(username, clientIp));
		}

		return stored !== null && constantTimeEqual(stored, token);
	}

	async revoke(username: string): Promise<void> {
		try {
			await this.cache.clearAccountSessions(username, "legacy");
			await this.cache.sharedDelete(...(await this.cache.sharedKeys(this.prefix(username))));
		} catch {
			this.cache.clearLocalAccountSessions(username, "legacy");
			await this.cache.deletePrefix(this.prefix(username));
		}
	}

	close(): void {
		if (this.ownsCache) this.cache.close();
	}

	private prefix(username: string): string {
		return `token_${username}-`;
	}

	private key(username: string, clientIp: string): string {
		return `${this.prefix(username)}${anonymizeIp(clientIp, today())}`;
	}
}
