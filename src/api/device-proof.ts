// Device-bound sessions. A client may send a hybrid public key when it signs in: X448 and ML-KEM-1024. The server
// answers with a ciphertext for it, and both sides derive the same 64 byte MAC key, which never crosses the network.
// Every request of that session must then carry a proof made with that key, so a token that leaks without it, from a
// log, a proxy or a copied request, can not be used or even keep the session alive. The key exchange is hybrid: the
// MAC key stays secret while either X448 or ML-KEM-1024 holds, also against quantum computers.
//
// deviceKey        = base64url(X448 public key (56) || ML-KEM-1024 encapsulation key (1568))
// deviceCiphertext = base64url(server X448 public key (56) || ML-KEM-1024 ciphertext (1568))
// MAC key          = HKDF-SHA-512(ikm = ML-KEM secret || X448 secret, salt = "passky-device-binding-v1",
//                    info = device X448 key || server X448 key || SHA-512(encapsulation key) || SHA-512(ciphertext))
//
// Passky-Proof: v1.<unix seconds>.<nonce>.<HMAC-SHA-512>
//
// The HMAC covers these lines, joined with \n:
//
//   passky-proof-v1
//   <method>
//   <path after /api/v1/, with the query>
//   <unix seconds>
//   <nonce>
//   <SHA-512 of the token, hex>
//   <SHA-512 of the request body, hex, of nothing when there is none>

import { X448 } from "@rabbit-company/curve448";
import MlKem from "@rabbit-company/ml-kem";
import type { Context } from "@rabbit-company/web";

import type { Cache } from "../cache.ts";
import { ApiError } from "./http.ts";

/** How far the client's clock may be from the server's. */
export const PROOF_WINDOW_SECONDS = 300;
export const MAC_KEY_LENGTH = 64;

const X448_LENGTH = X448.PUBLIC_KEY_LENGTH;
const KEM = MlKem.ML_KEM_1024;
const KEY_LENGTH = X448_LENGTH + KEM.PUBLIC_KEY_LENGTH;
const CIPHERTEXT_LENGTH = X448_LENGTH + KEM.CIPHERTEXT_LENGTH;
const API_PATH = "/api/v1/";
const encoder = new TextEncoder();

export function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
	const padded = text
		.replace(/-/g, "+")
		.replace(/_/g, "/")
		.padEnd(Math.ceil(text.length / 4) * 4, "=");
	return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

/** Length of `deviceKey` in characters. */
export const DEVICE_KEY_CHARACTERS = Math.ceil((KEY_LENGTH * 4) / 3);

async function sha512(data: Uint8Array | ArrayBuffer): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await crypto.subtle.digest("SHA-512", data instanceof ArrayBuffer ? data : new Uint8Array(data)));
}

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
	const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		joined.set(part, offset);
		offset += part.length;
	}
	return joined;
}

/**
 * The MAC key both sides derive from the two shared secrets and the public parts of the exchange. Exported for the
 * tests, which play the device.
 */
export async function deriveMacKey(
	kemSecret: Uint8Array,
	x448Secret: Uint8Array,
	deviceX448: Uint8Array,
	serverX448: Uint8Array,
	encapsulationKey: Uint8Array,
	kemCiphertext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
	// An all-zero X448 secret means a low-order public key, which would let an attacker fix that half of the secret.
	if (x448Secret.every((byte) => byte === 0)) throw new Error("Invalid X448 public key.");
	const ikm = concat(kemSecret, x448Secret);
	const info = concat(deviceX448, serverX448, await sha512(encapsulationKey), await sha512(kemCiphertext));
	try {
		const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
		const bits = await crypto.subtle.deriveBits(
			{ name: "HKDF", hash: "SHA-512", salt: encoder.encode("passky-device-binding-v1"), info },
			key,
			MAC_KEY_LENGTH * 8,
		);
		return new Uint8Array(bits);
	} finally {
		ikm.fill(0);
	}
}

/**
 * Answers a device's hybrid public key. Returns the ciphertext for the device and the MAC key, or `null` when the
 * key is not a valid X448 and ML-KEM-1024 public key.
 */
export async function bindDevice(deviceKey: string): Promise<{ ciphertext: string; macKey: Uint8Array<ArrayBuffer> } | null> {
	if (deviceKey.length !== DEVICE_KEY_CHARACTERS || !/^[A-Za-z0-9_-]+$/.test(deviceKey)) return null;
	const bytes = fromBase64Url(deviceKey);
	if (bytes.length !== KEY_LENGTH) return null;
	const deviceX448 = bytes.slice(0, X448_LENGTH);
	const encapsulationKey = bytes.slice(X448_LENGTH);

	const server = await X448.generateKeyPair();
	try {
		const x448Secret = await X448.sharedSecret(server.secretKey, deviceX448);
		const { ciphertext, sharedSecret } = await KEM.encapsulate(encapsulationKey);
		try {
			const macKey = await deriveMacKey(sharedSecret, x448Secret, deviceX448, server.publicKey, encapsulationKey, ciphertext);
			return { ciphertext: toBase64Url(concat(server.publicKey, ciphertext)), macKey };
		} finally {
			x448Secret.fill(0);
			sharedSecret.fill(0);
		}
	} catch {
		return null;
	} finally {
		server.secretKey.fill(0);
	}
}

/** Splits a device ciphertext. For the tests, which play the device. */
export function splitCiphertext(text: string): { serverX448: Uint8Array<ArrayBuffer>; kemCiphertext: Uint8Array<ArrayBuffer> } {
	const bytes = fromBase64Url(text);
	if (bytes.length !== CIPHERTEXT_LENGTH) throw new Error("Invalid device ciphertext.");
	return { serverX448: bytes.slice(0, X448_LENGTH), kemCiphertext: bytes.slice(X448_LENGTH) };
}

function refused(reason: "PROOF_REQUIRED" | "PROOF_INVALID" | "PROOF_EXPIRED", now: number): ApiError {
	// The server time lets a client with a wrong clock correct it and try again.
	return new ApiError(401, "UNAUTHORIZED", "Sign in to continue.", { reason, serverTime: now }, { "WWW-Authenticate": "Bearer" });
}

/** The lines a proof covers. */
export async function proofMessage(
	method: string,
	path: string,
	time: string,
	nonce: string,
	token: string,
	body: Uint8Array | ArrayBuffer,
): Promise<Uint8Array<ArrayBuffer>> {
	return encoder.encode(["passky-proof-v1", method, path, time, nonce, hex(await sha512(encoder.encode(token))), hex(await sha512(body))].join("\n"));
}

/** Checks the proof of a request to a session bound to `macKey`. Throws a 401 when it is missing or wrong. */
export async function checkProof(ctx: Context, cache: Cache, token: string, macKey: Uint8Array<ArrayBuffer>, now = Date.now()): Promise<void> {
	const header = ctx.req.headers.get("passky-proof") ?? "";
	if (!header) throw refused("PROOF_REQUIRED", now);

	const match = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{86})$/.exec(header);
	if (!match) throw refused("PROOF_INVALID", now);
	const [, time = "", nonce = "", mac = ""] = match;
	if (Math.abs(Number(time) - now / 1000) > PROOF_WINDOW_SECONDS) throw refused("PROOF_EXPIRED", now);

	const url = new URL(ctx.req.url);
	const start = url.pathname.indexOf(API_PATH);
	if (start === -1) throw refused("PROOF_INVALID", now);
	const body = ctx.req.body ? await ctx.req.clone().arrayBuffer() : new ArrayBuffer(0);
	const message = await proofMessage(ctx.req.method.toUpperCase(), url.pathname.slice(start + API_PATH.length) + url.search, time, nonce, token, body);

	const key = await crypto.subtle.importKey("raw", macKey, { name: "HMAC", hash: "SHA-512" }, false, ["verify"]);
	// WebCrypto compares the MAC in constant time.
	if (!(await crypto.subtle.verify("HMAC", key, fromBase64Url(mac), message))) throw refused("PROOF_INVALID", now);

	// Each proof works once. It is remembered for as long as its time is accepted.
	if (!(await cache.sharedAdd(`session-proof:${nonce}`, "1", PROOF_WINDOW_SECONDS * 2))) throw refused("PROOF_INVALID", now);
}
