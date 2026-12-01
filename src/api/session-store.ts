import type { Cache } from "../cache.ts";

export interface Session {
	username: string;
	key: string;
	created: number;
}

export const SESSION_IDLE_SECONDS = 30 * 60;
export const SESSION_LIFETIME_SECONDS = 12 * 60 * 60;

function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function digest(token: string): Promise<string> {
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
	return [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class SessionStore {
	constructor(
		private readonly cache: Cache,
		private readonly now: () => number = Date.now,
	) {}

	async create(username: string): Promise<{ token: string; expiresAt: string }> {
		const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
		const hash = await digest(token);
		const created = this.now();

		await this.cache.set(`session-token:${hash}`, username, SESSION_LIFETIME_SECONDS);
		await this.cache.set(this.key(username, hash), String(created), SESSION_IDLE_SECONDS);

		return { token, expiresAt: new Date(created + SESSION_IDLE_SECONDS * 1000).toISOString() };
	}

	async verify(token: string): Promise<Session | null> {
		if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;

		const hash = await digest(token);
		const username = await this.cache.get(`session-token:${hash}`);
		if (!username) return null;

		const key = this.key(username, hash);
		const created = Number(await this.cache.get(key));
		if (!created) return null;

		const remaining = Math.floor((created + SESSION_LIFETIME_SECONDS * 1000 - this.now()) / 1000);
		if (remaining <= 0) {
			await this.cache.delete(key, `session-token:${hash}`);
			return null;
		}

		await this.cache.set(key, String(created), Math.min(SESSION_IDLE_SECONDS, remaining));

		return { username, key, created };
	}

	async revoke(session: Session): Promise<void> {
		await this.cache.delete(session.key);
	}

	async revokeAll(username: string): Promise<void> {
		await this.cache.deletePrefix(`session:${username}:`);
	}

	private key(username: string, hash: string): string {
		return `session:${username}:${hash}`;
	}
}
