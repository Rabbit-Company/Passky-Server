import type { Cache } from "./cache.ts";

export const SECOND_FACTOR_FAILURES = 10;
export const SECOND_FACTOR_WINDOW_SECONDS = 3_600;

export class SecondFactorGuard {
	constructor(private readonly cache: Cache) {}

	async locked(username: string): Promise<boolean> {
		return Number(await this.cache.get(this.key(username))) >= SECOND_FACTOR_FAILURES;
	}

	async failed(username: string): Promise<void> {
		await this.cache.increment(this.key(username), SECOND_FACTOR_WINDOW_SECONDS);
	}

	async passed(username: string): Promise<void> {
		await this.cache.delete(this.key(username));
	}

	private key(username: string): string {
		return `second-factor-failures:${username}`;
	}
}
