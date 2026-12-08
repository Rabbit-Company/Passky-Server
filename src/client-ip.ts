// Where the client IP comes from. Sign-in tokens, sessions and rate limits are bound to it, so it must be the
// address the proxy in front of Passky saw, never one the client wrote into a header itself.

import { BlockList, isIPv6 } from "node:net";

import type { Middleware } from "@rabbit-company/web";
import { ipExtract } from "@rabbit-company/web-middleware/ip-extract";

export const reverseProxies = ["auto", "none", "burrowgate", "cloudflare", "x-forwarded-for", "x-real-ip"] as const;
export type ReverseProxy = (typeof reverseProxies)[number];

export interface ClientIpOptions {
	mode: ReverseProxy;
	/** Proxy addresses and CIDR ranges allowed to send client IP headers. */
	trustedProxies: string[];
	/** True when the operator listed the proxies. False for the default of loopback and private networks. */
	listed: boolean;
}

export function parseReverseProxy(value: string): ReverseProxy {
	const mode = (value.trim() || "auto").toLowerCase();
	if (!(reverseProxies as readonly string[]).includes(mode)) {
		throw new Error(`REVERSE_PROXY must be one of ${reverseProxies.join(", ")}.`);
	}
	return mode as ReverseProxy;
}

/**
 * BurrowGate signs the client IP, so it needs the origin secret, and the secret means BurrowGate is in front.
 * Unset, REVERSE_PROXY follows the secret, as before the setting existed.
 */
export function resolveReverseProxy(mode: ReverseProxy, burrowgateSecret: boolean): ReverseProxy {
	if (mode === "burrowgate" && !burrowgateSecret) throw new Error("REVERSE_PROXY=burrowgate needs BURROWGATE_ORIGIN_SECRET.");
	if (burrowgateSecret && mode !== "auto" && mode !== "burrowgate") {
		throw new Error(`BURROWGATE_ORIGIN_SECRET is set, so REVERSE_PROXY must be burrowgate or unset, not ${mode}.`);
	}
	return burrowgateSecret ? "burrowgate" : mode;
}

function blockList(ranges: string[]): BlockList {
	const list = new BlockList();
	for (const range of ranges) {
		const [address = "", prefix] = range.split("/");
		const type = isIPv6(address) ? "ipv6" : "ipv4";
		if (prefix === undefined) list.addAddress(address, type);
		else list.addSubnet(address, Number(prefix), type);
	}
	return list;
}

function contains(list: BlockList, ip: string | undefined): boolean {
	if (!ip) return false;
	try {
		return list.check(ip, isIPv6(ip) ? "ipv6" : "ipv4");
	} catch {
		return false;
	}
}

export function clientIpMiddleware<T extends Record<string, unknown>>(options: ClientIpOptions): Middleware<T> {
	const { mode, trustedProxies, listed } = options;

	if (mode === "burrowgate") throw new Error("BurrowGate takes the client IP from its signature, set up with BURROWGATE_ORIGIN_SECRET.");
	if (mode === "none") return ipExtract<T>("direct");
	if (mode === "cloudflare") return ipExtract<T>("cloudflare");
	if (trustedProxies.length === 0) {
		if (mode === "auto") return ipExtract<T>("direct");
		throw new Error(`REVERSE_PROXY=${mode} needs the proxy's address in TRUSTED_PROXIES.`);
	}

	const trustedHeaders = mode === "auto" ? ["x-forwarded-for", "x-real-ip"] : [mode];

	// A listed proxy is a proxy, so X-Forwarded-For is read from the right past every one of them.
	if (listed) return ipExtract<T>({ trustProxy: true, trustedProxies: [...trustedProxies], trustedHeaders, maxProxyChain: 5 });

	// The default trusts whole private networks, where clients live too. A LAN client would be passed over as
	// if it were a proxy, so only the entry the connecting proxy added, the rightmost one, is read.
	const proxies = blockList(trustedProxies);
	const forwarded = ipExtract<T>({ trustProxy: true, trustedHeaders, maxProxyChain: 1 });
	const direct = ipExtract<T>("direct");
	return (ctx, next) => (contains(proxies, ctx.clientIp) ? forwarded(ctx, next) : direct(ctx, next));
}
