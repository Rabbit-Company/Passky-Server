import { Algorithm, RateLimiter } from "@rabbit-company/web-middleware/rate-limit";

import { ApiError } from "./http.ts";

export const limits = {
	kdf: { max: 30, window: 60 },
	register: { max: 5, window: 3600 },
	login: { max: 10, window: 60 },
	reminder: { max: 3, window: 3600 },
	sensitive: { max: 10, window: 600 },
	default: { max: 300, window: 60 },
} as const;

export type LimitName = keyof typeof limits;

export class Limiter {
	private readonly limiters = new Map<LimitName, RateLimiter>();

	constructor(private readonly enabled: boolean) {
		for (const [name, limit] of Object.entries(limits)) {
			this.limiters.set(name as LimitName, new RateLimiter({ algorithm: Algorithm.SLIDING_WINDOW, max: limit.max, window: limit.window * 1000 }));
		}
	}

	check(name: LimitName, identifier: string): void {
		if (!this.enabled) return;

		const result = this.limiters.get(name)!.check(name, identifier);
		if (result.limited) {
			const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
			throw new ApiError(429, "RATE_LIMITED", "Too many requests. Please wait before trying again.", { retryAfter }, { "Retry-After": String(retryAfter) });
		}
	}

	clear(): void {
		for (const limiter of this.limiters.values()) limiter.clear();
	}
}
