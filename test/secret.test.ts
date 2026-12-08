import { describe, expect, test } from "bun:test";

import { deriveKey, randomSecret } from "../src/secret.ts";

describe("SERVER_SECRET", () => {
	test("gives every use its own key", async () => {
		const secret = "a".repeat(64);
		const ip = await deriveKey(secret, "session-ip", 64);
		const device = await deriveKey(secret, "session-device-key", 64);
		expect(ip).toHaveLength(64);
		expect(Buffer.from(ip).equals(Buffer.from(device))).toBe(false);
		expect(Buffer.from(ip).equals(Buffer.from(await deriveKey(secret, "session-ip", 64)))).toBe(true);
		expect(Buffer.from(ip).equals(Buffer.from(await deriveKey("b".repeat(64), "session-ip", 64)))).toBe(false);
	});

	test("makes a 32 byte random secret when unset", () => {
		expect(randomSecret()).toMatch(/^[0-9a-f]{64}$/);
		expect(randomSecret()).not.toBe(randomSecret());
	});
});
