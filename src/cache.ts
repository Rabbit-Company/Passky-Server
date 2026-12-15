import { RedisClient } from "bun";

import { config } from "./config.ts";

/** The shared store (Redis) could not be reached. Requests that need it answer 503. */
export class StoreUnavailableError extends Error {
	constructor(cause?: unknown) {
		super("The session store is unavailable.", { cause });
		this.name = "StoreUnavailableError";
	}
}

interface CacheEntry {
	value: string;
	expiresAt: number;
}

export interface AccountSessionMember {
	id: string;
	kind: "rest" | "legacy";
	primary: string;
	keys: string[];
	created: number;
}

export interface AccountSessionWrite {
	key: string;
	value: string;
	ttl: number;
}

export const MAX_ACCOUNT_SESSIONS = 32;
/** The list of an account's sessions must outlast the longest session (src/api/session-store.ts), or sign out everywhere misses some. */
export const ACCOUNT_SESSION_INDEX_TTL = 31 * 24 * 60 * 60;

const reserveSessionScript = `
local index = KEYS[1]
local incoming = cjson.decode(ARGV[1])
local writes = cjson.decode(ARGV[2])
local maximum = tonumber(ARGV[3])
local members = redis.call('ZRANGE', index, 0, -1)
for _, raw in ipairs(members) do
  local member = cjson.decode(raw)
  if member.primary == incoming.primary or (redis.call('ZCARD', index) >= maximum and redis.call('EXISTS', member.primary) == 0) then
    redis.call('ZREM', index, raw)
    if member.primary ~= incoming.primary then
      for _, key in ipairs(member.keys) do redis.call('DEL', key) end
    end
  end
end
while redis.call('ZCARD', index) >= maximum do
  local raw = redis.call('ZRANGE', index, 0, 0)[1]
  local member = cjson.decode(raw)
  redis.call('ZREM', index, raw)
  for _, key in ipairs(member.keys) do redis.call('DEL', key) end
end
for _, write in ipairs(writes) do redis.call('SET', write.key, write.value, 'EX', write.ttl) end
local score = incoming.created * 1000
local newest = redis.call('ZREVRANGE', index, 0, 0, 'WITHSCORES')
if newest[2] and tonumber(newest[2]) >= score then score = tonumber(newest[2]) + 1 end
redis.call('ZADD', index, score, ARGV[1])
redis.call('EXPIRE', index, ARGV[4])
return 1
`;

const removeSessionScript = `
local members = redis.call('ZRANGE', KEYS[1], 0, -1)
for _, raw in ipairs(members) do
  local member = cjson.decode(raw)
  if member.id == ARGV[1] and member.kind == ARGV[2] then
    redis.call('ZREM', KEYS[1], raw)
    for _, key in ipairs(member.keys) do redis.call('DEL', key) end
    return 1
  end
end
return 0
`;

const clearSessionsScript = `
local members = redis.call('ZRANGE', KEYS[1], 0, -1)
for _, raw in ipairs(members) do
  local member = cjson.decode(raw)
  if member.kind == ARGV[1] then
    redis.call('ZREM', KEYS[1], raw)
    for _, key in ipairs(member.keys) do redis.call('DEL', key) end
  end
end
return 1
`;

const TLS_HOST_PREFIX = /^(?:tls|ssl|tlsv1(?:\.[0-3])?):\/\//i;

export function legacyRedisUrl(host: string, port: number, password: string): string {
	const scheme = TLS_HOST_PREFIX.test(host) ? "rediss" : "redis";
	const credentials = password ? `:${encodeURIComponent(password)}@` : "";

	return `${scheme}://${credentials}${host.replace(TLS_HOST_PREFIX, "")}:${port}`;
}

function redisUrl(): string | null {
	if (config.redis.url) return config.redis.url;
	if (!Bun.env.REDIS_HOST) return null;

	return legacyRedisUrl(config.redis.host, config.redis.port, config.redis.password);
}

export class Cache {
	private readonly memory = new Map<string, CacheEntry>();
	private readonly redis = this.createRedisClient();
	private connecting: Promise<void> | null = null;
	private redisAvailable = this.redis !== null;
	private readonly purgeTimer = setInterval(() => this.purgeExpired(), 60_000);

	constructor() {
		this.purgeTimer.unref();
	}

	private createRedisClient(): RedisClient | null {
		const url = redisUrl();

		if (!url) return null;

		try {
			return new RedisClient(url, {
				connectionTimeout: 500,
				enableOfflineQueue: false,
				maxRetries: 0,
			});
		} catch {
			console.warn("Redis settings could not be parsed. Passky will use in-memory storage.");
			return null;
		}
	}

	private async connectedRedis(): Promise<RedisClient> {
		const redis = this.redis;
		if (!redis) throw new Error("Redis is not configured.");
		if (!redis.connected) {
			this.connecting ??= redis.connect().finally(() => {
				this.connecting = null;
			});
			await this.connecting;
		}
		return redis;
	}

	async get(key: string): Promise<string | null> {
		const local = this.memory.get(key);

		if (local && local.expiresAt > Date.now()) return local.value;
		if (local) this.memory.delete(key);

		if (!this.redis || !this.redisAvailable) return null;

		try {
			return await (await this.connectedRedis()).get(key);
		} catch {
			this.redisAvailable = false;
			return null;
		}
	}

	/** Runs a command on the shared store. Any failure there becomes a {@link StoreUnavailableError}. */
	private async shared<T>(run: (redis: RedisClient) => Promise<T>): Promise<T> {
		try {
			return await run(await this.connectedRedis());
		} catch (error) {
			throw new StoreUnavailableError(error);
		}
	}

	async sharedGet(key: string): Promise<string | null> {
		if (this.redis) return this.shared((redis) => redis.get(key));
		return this.get(key);
	}

	async sharedSet(key: string, value: string, ttlSeconds: number): Promise<void> {
		if (this.redis) {
			await this.shared((redis) => redis.set(key, value, "EX", ttlSeconds));
			return;
		}
		await this.set(key, value, ttlSeconds);
	}

	/** Sets the key only when it does not exist yet. Returns `false` when it did. */
	async sharedAdd(key: string, value: string, ttlSeconds: number): Promise<boolean> {
		if (this.redis) return (await this.shared((redis) => redis.send("SET", [key, value, "NX", "EX", String(ttlSeconds)]))) !== null;
		return this.add(key, value, ttlSeconds);
	}

	async sharedTouch(key: string, value: string, ttlSeconds: number): Promise<boolean> {
		if (this.redis) return (await this.shared((redis) => redis.send("SET", [key, value, "XX", "EX", String(ttlSeconds)]))) !== null;
		const current = this.memory.get(key);
		if (!current || current.expiresAt <= Date.now()) return false;
		await this.set(key, value, ttlSeconds);
		return true;
	}

	async sharedDelete(...keys: string[]): Promise<void> {
		if (this.redis) {
			if (keys.length > 0) await this.shared((redis) => redis.del(...keys));
			return;
		}
		await this.delete(...keys);
	}

	async sharedKeys(prefix: string): Promise<string[]> {
		if (this.redis) {
			const found: string[] = [];
			let cursor = "0";
			do {
				const [next, keys] = (await this.shared((redis) => redis.send("SCAN", [cursor, "MATCH", `${prefix}*`, "COUNT", "100"]))) as [string, string[]];
				found.push(...keys);
				cursor = next;
			} while (cursor !== "0");
			return [...new Set(found)];
		}
		this.purgeExpired();
		return [...this.memory.keys()].filter((key) => key.startsWith(prefix));
	}

	private accountIndex(username: string): string {
		return `account-sessions:${username}`;
	}

	private localAccountSessions(username: string): AccountSessionMember[] {
		const entry = this.memory.get(this.accountIndex(username));
		if (!entry || entry.expiresAt <= Date.now()) return [];
		try {
			return JSON.parse(entry.value) as AccountSessionMember[];
		} catch {
			return [];
		}
	}

	private localWriteAccountSessions(username: string, members: AccountSessionMember[]): void {
		this.memory.set(this.accountIndex(username), { value: JSON.stringify(members), expiresAt: Date.now() + ACCOUNT_SESSION_INDEX_TTL * 1000 });
	}

	private localReserveAccountSession(username: string, member: AccountSessionMember, writes: AccountSessionWrite[]): void {
		const now = Date.now();
		const active = this.localAccountSessions(username).filter((current) => {
			if (current.primary === member.primary) return false;
			const entry = this.memory.get(current.primary);
			if (entry && entry.expiresAt > now) return true;
			for (const key of current.keys) this.memory.delete(key);
			return false;
		});
		active.sort((left, right) => left.created - right.created);
		while (active.length >= MAX_ACCOUNT_SESSIONS) {
			const oldest = active.shift()!;
			for (const key of oldest.keys) this.memory.delete(key);
		}
		for (const write of writes) this.memory.set(write.key, { value: write.value, expiresAt: now + write.ttl * 1000 });
		active.push(member);
		this.localWriteAccountSessions(username, active);
	}

	reserveLocalAccountSession(username: string, member: AccountSessionMember, writes: AccountSessionWrite[]): void {
		this.localReserveAccountSession(username, member, writes);
	}

	async reserveAccountSession(username: string, member: AccountSessionMember, writes: AccountSessionWrite[], allowLocalFallback = false): Promise<void> {
		if (this.redis) {
			try {
				await (
					await this.connectedRedis()
				).send("EVAL", [
					reserveSessionScript,
					"1",
					this.accountIndex(username),
					JSON.stringify(member),
					JSON.stringify(writes),
					String(MAX_ACCOUNT_SESSIONS),
					String(ACCOUNT_SESSION_INDEX_TTL),
				]);
				return;
			} catch (error) {
				if (!allowLocalFallback) throw new StoreUnavailableError(error);
			}
		}
		this.localReserveAccountSession(username, member, writes);
	}

	/**
	 * Keeps the list of an account's sessions as long as a session in it is used. The list otherwise lasts from the last
	 * sign in, and a session that outlived it would be missed by sign out everywhere.
	 */
	async keepAccountSessions(username: string): Promise<void> {
		if (this.redis) {
			await this.shared((redis) => redis.send("EXPIRE", [this.accountIndex(username), String(ACCOUNT_SESSION_INDEX_TTL)]));
			return;
		}
		const entry = this.memory.get(this.accountIndex(username));
		if (entry && entry.expiresAt > Date.now()) entry.expiresAt = Date.now() + ACCOUNT_SESSION_INDEX_TTL * 1000;
	}

	async accountSessions(username: string, allowLocalFallback = false): Promise<AccountSessionMember[]> {
		if (this.redis) {
			try {
				const members = (await (await this.connectedRedis()).send("ZRANGE", [this.accountIndex(username), "0", "-1"])) as string[];
				return members.map((member) => JSON.parse(member) as AccountSessionMember);
			} catch (error) {
				if (!allowLocalFallback) throw new StoreUnavailableError(error);
			}
		}
		return this.localAccountSessions(username);
	}

	async removeAccountSession(username: string, id: string, kind: AccountSessionMember["kind"], allowLocalFallback = false): Promise<boolean> {
		if (this.redis) {
			try {
				return Number(await (await this.connectedRedis()).send("EVAL", [removeSessionScript, "1", this.accountIndex(username), id, kind])) === 1;
			} catch (error) {
				if (!allowLocalFallback) throw new StoreUnavailableError(error);
			}
		}
		const members = this.localAccountSessions(username);
		const member = members.find((candidate) => candidate.id === id && candidate.kind === kind);
		if (!member) return false;
		for (const key of member.keys) this.memory.delete(key);
		this.localWriteAccountSessions(
			username,
			members.filter((candidate) => candidate !== member),
		);
		return true;
	}

	async clearAccountSessions(username: string, kind: AccountSessionMember["kind"], allowLocalFallback = false): Promise<void> {
		if (this.redis) {
			try {
				await (await this.connectedRedis()).send("EVAL", [clearSessionsScript, "1", this.accountIndex(username), kind]);
				return;
			} catch (error) {
				if (!allowLocalFallback) throw new StoreUnavailableError(error);
			}
		}
		const members = this.localAccountSessions(username);
		for (const member of members) if (member.kind === kind) for (const key of member.keys) this.memory.delete(key);
		this.localWriteAccountSessions(
			username,
			members.filter((member) => member.kind !== kind),
		);
	}

	clearLocalAccountSessions(username: string, kind: AccountSessionMember["kind"]): void {
		const members = this.localAccountSessions(username);
		for (const member of members) if (member.kind === kind) for (const key of member.keys) this.memory.delete(key);
		this.localWriteAccountSessions(
			username,
			members.filter((member) => member.kind !== kind),
		);
	}

	async set(key: string, value: string, ttlSeconds: number): Promise<void> {
		this.memory.set(key, {
			value,
			expiresAt: Date.now() + ttlSeconds * 1_000,
		});

		if (!this.redis || !this.redisAvailable) return;

		try {
			await (await this.connectedRedis()).set(key, value, "EX", ttlSeconds);
		} catch {
			this.redisAvailable = false;
		}
	}

	async add(key: string, value: string, ttlSeconds: number): Promise<boolean> {
		const local = this.memory.get(key);
		if (local && local.expiresAt > Date.now()) return false;

		if (this.redis && this.redisAvailable) {
			try {
				if ((await (await this.connectedRedis()).send("SET", [key, value, "NX", "EX", String(ttlSeconds)])) === null) return false;
			} catch {
				this.redisAvailable = false;
			}
		}

		this.memory.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1_000 });
		return true;
	}

	async increment(key: string, ttlSeconds: number): Promise<number> {
		const now = Date.now();
		const local = this.memory.get(key);
		const current = local && local.expiresAt > now ? local : null;
		let count = (current ? Number(current.value) : 0) + 1;

		if (this.redis && this.redisAvailable) {
			try {
				const redis = await this.connectedRedis();
				count = Number(await redis.send("INCR", [key]));
				if (count === 1) await redis.send("EXPIRE", [key, String(ttlSeconds)]);
			} catch {
				this.redisAvailable = false;
			}
		}

		this.memory.set(key, { value: String(count), expiresAt: current?.expiresAt ?? now + ttlSeconds * 1_000 });
		return count;
	}

	async delete(...keys: string[]): Promise<void> {
		for (const key of keys) this.memory.delete(key);

		if (!this.redis || !this.redisAvailable || keys.length === 0) return;

		try {
			await (await this.connectedRedis()).del(...keys);
		} catch {
			this.redisAvailable = false;
		}
	}

	async deletePrefix(prefix: string): Promise<void> {
		for (const key of this.memory.keys()) {
			if (key.startsWith(prefix)) this.memory.delete(key);
		}

		if (!this.redis || !this.redisAvailable) return;

		try {
			let cursor = "0";

			do {
				const [next, keys] = (await this.shared((redis) => redis.send("SCAN", [cursor, "MATCH", `${prefix}*`, "COUNT", "100"]))) as [string, string[]];
				if (keys.length > 0) await this.shared((redis) => redis.del(...keys));
				cursor = next;
			} while (cursor !== "0");
		} catch {
			this.redisAvailable = false;
		}
	}

	purgeExpired(): void {
		const now = Date.now();

		for (const [key, entry] of this.memory) {
			if (entry.expiresAt <= now) this.memory.delete(key);
		}
	}

	close(): void {
		clearInterval(this.purgeTimer);
		this.redis?.close();
	}
}
