import { describe, expect, test } from "bun:test";

import { Web } from "@rabbit-company/web";

import { clientIpMiddleware, parseReverseProxy, resolveReverseProxy, type ClientIpOptions } from "../src/client-ip.ts";
import { parseTrustedProxies } from "../src/config.ts";

const privateNetworks = parseTrustedProxies("");

/** The client IP Passky sees for a request from `peer` with these headers. */
async function seen(options: ClientIpOptions, peer: string, headers: Record<string, string>): Promise<string | undefined> {
	const app = new Web();
	app.use((ctx, next) => {
		ctx.clientIp = peer;
		return next();
	});
	app.use(clientIpMiddleware(options));
	app.get("/", (ctx) => ctx.json({ ip: ctx.clientIp ?? null }));
	const response = await app.handle(new Request("http://passky.test/", { headers }));
	return ((await response.json()) as { ip: string | null }).ip ?? undefined;
}

const auto: ClientIpOptions = { mode: "auto", trustedProxies: privateNetworks, listed: false };

describe("REVERSE_PROXY", () => {
	test("is auto when unset and rejects unknown values", () => {
		expect(parseReverseProxy("")).toBe("auto");
		expect(parseReverseProxy(" Cloudflare ")).toBe("cloudflare");
		expect(() => parseReverseProxy("nginx")).toThrow("REVERSE_PROXY must be one of");
	});

	test("follows the BurrowGate secret when unset and refuses a conflicting value", () => {
		expect(resolveReverseProxy("auto", true)).toBe("burrowgate");
		expect(resolveReverseProxy("burrowgate", true)).toBe("burrowgate");
		expect(resolveReverseProxy("auto", false)).toBe("auto");
		expect(() => resolveReverseProxy("burrowgate", false)).toThrow("BURROWGATE_ORIGIN_SECRET");
		expect(() => resolveReverseProxy("cloudflare", true)).toThrow("must be burrowgate or unset");
	});

	test("needs a proxy address for a header mode", () => {
		expect(() => clientIpMiddleware({ mode: "x-real-ip", trustedProxies: [], listed: true })).toThrow("TRUSTED_PROXIES");
		expect(() => clientIpMiddleware({ mode: "auto", trustedProxies: [], listed: true })).not.toThrow();
	});
});

describe("auto with the default private networks", () => {
	test("uses the address a proxy on the LAN or in Docker appended", async () => {
		expect(await seen(auto, "172.18.0.5", { "x-forwarded-for": "198.51.100.20" })).toBe("198.51.100.20");
	});

	test("keeps LAN clients apart and ignores addresses they write in front", async () => {
		expect(await seen(auto, "172.18.0.5", { "x-forwarded-for": "192.168.1.50" })).toBe("192.168.1.50");
		expect(await seen(auto, "172.18.0.5", { "x-forwarded-for": "6.6.6.6, 192.168.1.50" })).toBe("192.168.1.50");
	});

	test("falls back to X-Real-IP only without X-Forwarded-For", async () => {
		expect(await seen(auto, "172.18.0.5", { "x-real-ip": "198.51.100.20" })).toBe("198.51.100.20");
		expect(await seen(auto, "172.18.0.5", { "x-real-ip": "6.6.6.6", "x-forwarded-for": "198.51.100.20" })).toBe("198.51.100.20");
	});

	test("no longer trusts CF-Connecting-IP", async () => {
		expect(await seen(auto, "172.18.0.5", { "cf-connecting-ip": "6.6.6.6" })).toBe("172.18.0.5");
	});

	test("ignores headers from a client that connects directly", async () => {
		expect(await seen(auto, "203.0.113.9", { "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6" })).toBe("203.0.113.9");
	});
});

describe("listed proxies", () => {
	test("read X-Forwarded-For from the right past every listed proxy", async () => {
		const options: ClientIpOptions = { mode: "x-forwarded-for", trustedProxies: ["10.0.0.5", "173.245.48.0/20"], listed: true };
		expect(await seen(options, "10.0.0.5", { "x-forwarded-for": "6.6.6.6, 198.51.100.20, 173.245.48.7" })).toBe("198.51.100.20");
		expect(await seen(options, "10.0.0.5", { "x-real-ip": "6.6.6.6" })).toBe("10.0.0.5");
	});

	test("read only X-Real-IP in that mode", async () => {
		const options: ClientIpOptions = { mode: "x-real-ip", trustedProxies: ["10.0.0.5"], listed: true };
		expect(await seen(options, "10.0.0.5", { "x-real-ip": "198.51.100.20", "x-forwarded-for": "6.6.6.6" })).toBe("198.51.100.20");
	});
});

describe("other modes", () => {
	test("none ignores every header", async () => {
		const options: ClientIpOptions = { mode: "none", trustedProxies: privateNetworks, listed: false };
		expect(await seen(options, "172.18.0.5", { "x-forwarded-for": "6.6.6.6", "x-real-ip": "6.6.6.6" })).toBe("172.18.0.5");
	});

	test("cloudflare trusts CF-Connecting-IP only from Cloudflare", async () => {
		const options: ClientIpOptions = { mode: "cloudflare", trustedProxies: privateNetworks, listed: false };
		expect(await seen(options, "173.245.48.7", { "cf-connecting-ip": "198.51.100.20" })).toBe("198.51.100.20");
		expect(await seen(options, "203.0.113.9", { "cf-connecting-ip": "6.6.6.6" })).toBe("203.0.113.9");
	});
});
