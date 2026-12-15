import XChaCha20Poly1305 from "@rabbit-company/xchacha20/poly1305";

import type { AccountSessionMember, Cache } from "../cache.ts";
import { randomSecret, deriveKey } from "../secret.ts";
import { constantTimeEqual } from "../security.ts";
import { MAC_KEY_LENGTH, fromBase64Url } from "./device-proof.ts";

export type ClientKind =
	"web" | "chromium-extension" | "firefox-extension" | "safari-extension" | "android" | "windows" | "linux" | "macos" | "ios" | "unknown";

export interface Session {
	username: string;
	id: string;
	key: string;
	created: number;
	lastSeen: number;
	client: ClientKind;
	version: string;
	/** Whether every request must carry a proof made with the device's MAC key. */
	deviceBound?: boolean;
	/** Whether the session works only from the IP it signed in from. */
	ipBound?: boolean;
	/** The MAC key of a device-bound session. Only in memory while a request is handled, never stored like this. */
	macKey?: Uint8Array<ArrayBuffer>;
}

interface StoredSession extends Session {
	ipTag: string;
	/** The MAC key of a device-bound session, encrypted with XChaCha20-Poly1305 under a key from the server secret. */
	deviceMac?: string;
	/** Set when the person chose at sign in that this device may change its network. See {@link followsNetwork}. */
	anyIp?: true;
}

/** How long a session lasts without requests and how long at most, in seconds. */
export interface SessionLimits {
	idle: number;
	lifetime: number;
}

/** The web app, and clients that did not say what they are. The app locks the vault on the device when it is idle. */
export const WEB_SESSION: SessionLimits = { idle: 4 * 60 * 60, lifetime: 24 * 60 * 60 };

/**
 * Apps and extensions with a session bound to a key on the device, so the token alone is useless. They unlock the
 * vault with the master password, a fingerprint or Face ID, and ask for the second factor again only when this ends.
 */
export const DEVICE_SESSION: SessionLimits = { idle: 14 * 24 * 60 * 60, lifetime: 30 * 24 * 60 * 60 };

/**
 * Sessions from before IP binding, which the server no longer starts. They keep the limits they had, since nothing
 * ties them to a network or a device.
 */
export const UNBOUND_SESSION: SessionLimits = { idle: 30 * 60, lifetime: 12 * 60 * 60 };

/** The longest any session lasts. */
export const MAX_SESSION_LIFETIME_SECONDS = DEVICE_SESSION.lifetime;

const deviceClients = new Set<ClientKind>(["chromium-extension", "firefox-extension", "safari-extension", "android", "windows", "linux", "macos", "ios"]);

/**
 * Whether a session may be used from another IP. Only when the person chose it at sign in, and only for an app or
 * extension whose session is bound to its device, so a token without the key on that device is still useless.
 */
export function followsNetwork(session: { client?: ClientKind; deviceMac?: string; anyIp?: true }): boolean {
	return session.anyIp === true && sessionLimits(session) === DEVICE_SESSION;
}

/** Only an app or extension whose session is bound to its device gets the long limits. */
export function sessionLimits(session: { client?: ClientKind; deviceBound?: boolean; deviceMac?: string }): SessionLimits {
	const bound = session.deviceBound === true || typeof session.deviceMac === "string";
	return bound && session.client !== undefined && deviceClients.has(session.client) ? DEVICE_SESSION : WEB_SESSION;
}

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

function normalizeIp(ip: string): string {
	const address = ip.trim().toLowerCase();
	if (address.startsWith("::ffff:")) return address.slice(7);
	if (address.includes(":")) {
		try {
			return new URL(`http://[${address}]/`).hostname;
		} catch {}
	}
	return address;
}

export class SessionStore {
	/** Makes the IP fingerprints. HMAC-SHA-512, so it matches the device proofs. */
	private readonly ipKey: Promise<CryptoKey>;
	/** Encrypts the MAC keys of device-bound sessions, so a copy of the session store alone does not reveal them. */
	private readonly storageKey: Promise<Uint8Array<ArrayBuffer>>;

	constructor(
		private readonly cache: Cache,
		private readonly now: () => number = Date.now,
		secret: string = randomSecret(),
	) {
		this.ipKey = deriveKey(secret, "session-ip", 64).then((bytes) => crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]));
		this.storageKey = deriveKey(secret, "session-device-key", XChaCha20Poly1305.KEY_LENGTH);
	}

	private async sealMacKey(id: string, macKey: Uint8Array): Promise<string> {
		return XChaCha20Poly1305.encrypt(toBase64Url(macKey), await this.storageKey, `passky-session:${id}`);
	}

	private async openMacKey(id: string, sealed: string): Promise<Uint8Array<ArrayBuffer> | null> {
		try {
			const macKey = fromBase64Url(await XChaCha20Poly1305.decrypt(sealed, await this.storageKey, `passky-session:${id}`));
			return macKey.length === MAC_KEY_LENGTH ? macKey : null;
		} catch {
			return null;
		}
	}

	private async ipTag(id: string, ip: string): Promise<string> {
		const tag = new Uint8Array(await crypto.subtle.sign("HMAC", await this.ipKey, new TextEncoder().encode(`${id}|${normalizeIp(ip)}`)));
		return [...tag].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}

	private key(username: string, id: string): string {
		return `session:${username}:${id}`;
	}

	private remaining(
		session: { created: number; lastSeen?: number; client?: ClientKind; deviceMac?: string },
		limits: SessionLimits = sessionLimits(session),
	): number {
		const now = this.now();
		// The store also ends idle sessions itself, so a cache that keeps a key too long can not keep a session alive.
		if (session.lastSeen !== undefined && now - session.lastSeen >= limits.idle * 1000) return 0;
		return Math.min(limits.idle, Math.floor((session.created + limits.lifetime * 1000 - now) / 1000));
	}

	private async read(key: string): Promise<StoredSession | null> {
		const value = await this.cache.sharedGet(key);
		if (!value) return null;
		try {
			const session = JSON.parse(value) as StoredSession;
			return session.key === key && Number.isSafeInteger(session.created) ? session : null;
		} catch {
			return null;
		}
	}

	/**
	 * Starts a session. With `macKey`, every request must carry a proof made with it. `anyIp` lets the session be used
	 * from another IP once the client says it is an app, and only with `macKey`.
	 */
	async create(username: string, ip = "0.0.0.0", macKey?: Uint8Array, anyIp = false): Promise<{ token: string; expiresAt: string }> {
		const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
		const hash = await digest(token);
		const id = crypto.randomUUID();
		const created = this.now();
		const key = `session-token:${hash}`;
		const session: StoredSession = {
			username,
			id,
			key,
			created,
			lastSeen: created,
			client: "unknown",
			version: "",
			ipTag: await this.ipTag(id, ip),
			...(macKey ? { deviceMac: await this.sealMacKey(id, macKey) } : {}),
			...(macKey && anyIp ? { anyIp: true as const } : {}),
		};
		await this.cache.reserveAccountSession(username, { id, kind: "rest", primary: key, keys: [key], created }, [
			{ key, value: JSON.stringify(session), ttl: WEB_SESSION.idle },
		]);

		// Every session starts with the web limits. The longer ones start once the client says it is an app.
		return { token, expiresAt: new Date(created + WEB_SESSION.idle * 1000).toISOString() };
	}

	/**
	 * Finds the session of a token and keeps it alive. A session bound to a device is only kept alive after `prove`
	 * accepted the request's proof, so a token without its device key can not even extend the session. Without
	 * `prove`, bound sessions are refused.
	 */
	async verify(token: string, ip = "0.0.0.0", prove?: (macKey: Uint8Array<ArrayBuffer>) => Promise<void>): Promise<Session | null> {
		if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
		const hash = await digest(token);
		const tokenKey = `session-token:${hash}`;
		const mapping = await this.cache.sharedGet(tokenKey);
		if (!mapping) return null;
		if (/^[a-z0-9._]{6,30}$/.test(mapping)) {
			const key = `session:${mapping}:${hash}`;
			const created = Number(await this.cache.sharedGet(key));
			if (!created || this.remaining({ created }, UNBOUND_SESSION) <= 0) return null;
			const lastSeen = this.now();
			if (!(await this.cache.sharedTouch(key, String(created), this.remaining({ created }, UNBOUND_SESSION)))) return null;
			return { username: mapping, id: hash, key, created, lastSeen, client: "unknown", version: "" };
		}

		let username: string;
		let id: string;
		let stored: StoredSession;
		try {
			const parsed = JSON.parse(mapping) as StoredSession;
			({ username, id } = parsed);
			stored = parsed;
		} catch {
			return null;
		}
		const key = Number.isSafeInteger(stored.created) ? tokenKey : this.key(username, id);
		const session = key === tokenKey ? stored : await this.read(key);
		if (!session || this.remaining(session) <= 0) return null;
		if (session.key !== key || typeof session.ipTag !== "string") return null;
		if (!followsNetwork(session) && !constantTimeEqual(session.ipTag, await this.ipTag(id, ip))) return null;
		let macKey: Uint8Array<ArrayBuffer> | null = null;
		if (typeof session.deviceMac === "string") {
			macKey = await this.openMacKey(id, session.deviceMac);
			// A key that does not open was sealed under another server secret. The session can not be used.
			if (!macKey || !prove) return null;
			await prove(macKey);
		}

		const lastSeen = this.now();
		if (!(await this.cache.sharedTouch(key, JSON.stringify({ ...session, lastSeen }), this.remaining({ ...session, lastSeen })))) return null;
		await this.cache.keepAccountSessions(username);
		return {
			username,
			id,
			key,
			created: session.created,
			lastSeen,
			client: session.client,
			version: session.version,
			deviceBound: macKey !== null,
			ipBound: !followsNetwork(session),
			...(macKey ? { macKey } : {}),
		};
	}

	/** Whether this token belonged to a session that was revoked, not one that expired. */
	async wasRevoked(token: string): Promise<boolean> {
		if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
		return (await this.cache.sharedGet(`session-revoked:${await digest(token)}`)) !== null;
	}

	/**
	 * Remembers revoked sessions until they would have ended anyway, so their clients learn they were signed out
	 * and ask for a full sign in instead of renewing with the keys they hold.
	 */
	private async markRevoked(members: AccountSessionMember[]): Promise<void> {
		await Promise.all(
			members.map((member) => {
				const hash = member.keys.map((key) => /^session-token:([0-9a-f]{64})$/.exec(key)?.[1]).find(Boolean);
				const ttl = Math.floor((member.created + MAX_SESSION_LIFETIME_SECONDS * 1000 - this.now()) / 1000);
				return hash && ttl > 0 ? this.cache.sharedSet(`session-revoked:${hash}`, "1", ttl) : undefined;
			}),
		);
	}

	private async restMembers(username: string): Promise<AccountSessionMember[]> {
		return (await this.cache.accountSessions(username)).filter((member) => member.kind === "rest");
	}

	async list(username: string): Promise<Session[]> {
		const members = await this.restMembers(username);
		const sessions = await Promise.all(members.map((member) => this.read(member.primary)));
		return sessions
			.filter((session): session is StoredSession => session !== null && this.remaining(session) > 0)
			.map(({ deviceMac, anyIp, ...session }) => ({
				...session,
				deviceBound: typeof deviceMac === "string",
				ipBound: !followsNetwork({ ...session, ...(deviceMac ? { deviceMac } : {}), ...(anyIp ? { anyIp } : {}) }),
			}));
	}

	/**
	 * Records what the client is. A session says it once: otherwise a web session that leaked could call itself an app
	 * to last longer. The version may change, after an update.
	 */
	async updateClient(session: Session, client: ClientKind, version: string): Promise<void> {
		const current = await this.read(session.key);
		if (!current) return;
		const updated = { ...current, client: current.client === "unknown" ? client : current.client, version };
		const ttl = this.remaining(updated);
		if (ttl > 0) await this.cache.sharedTouch(session.key, JSON.stringify(updated), ttl);
	}

	/** Binds the session to the IP of this request again. Turning it off takes a new sign in. */
	async bindToIp(session: Session, ip: string): Promise<void> {
		const current = await this.read(session.key);
		if (!current) return;
		const { anyIp: _anyIp, ...bound } = current;
		const updated: StoredSession = { ...bound, ipTag: await this.ipTag(current.id, ip) };
		const ttl = this.remaining(updated);
		if (ttl > 0) await this.cache.sharedTouch(session.key, JSON.stringify(updated), ttl);
	}

	async revoke(session: Session): Promise<void> {
		if (await this.cache.removeAccountSession(session.username, session.id, "rest")) return;
		await this.cache.sharedDelete(session.key, ...(session.id.length === 64 ? [`session-token:${session.id}`] : []));
	}

	async revokeById(username: string, id: string): Promise<boolean> {
		const member = (await this.restMembers(username)).find((candidate) => candidate.id === id);
		if (!member) return false;
		await this.markRevoked([member]);
		return this.cache.removeAccountSession(username, id, "rest");
	}

	async revokeAll(username: string): Promise<void> {
		await this.markRevoked(await this.restMembers(username));
		await this.cache.clearAccountSessions(username, "rest");
		await this.cache.sharedDelete(...(await this.cache.sharedKeys(`session:${username}:`)));
	}
}
