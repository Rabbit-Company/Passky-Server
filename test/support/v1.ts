import { expect } from "bun:test";
import { X448 } from "@rabbit-company/curve448";
import MlKem from "@rabbit-company/ml-kem";

import { deriveMacKey, proofMessage, splitCiphertext, toBase64Url } from "../../src/api/device-proof.ts";
import { clientHash, encryptedValue, type Fixture } from "../helpers.ts";

export const kdf = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA";

export interface V1Response {
	status: number;
	headers: Headers;
	body: any;
}

interface RequestOptions {
	body?: unknown;
	raw?: string;
	token?: string;
	ip?: string;
	headers?: Record<string, string>;
	/** Leave out the proof of a device-bound session. */
	unsigned?: boolean;
	/** Sign with this time instead of now, in milliseconds. */
	signedAt?: number;
}

/** A device during and after the key exchange, as a client keeps it. */
export interface TestDevice {
	x448: { publicKey: Uint8Array; secretKey: Uint8Array };
	kem: { publicKey: Uint8Array; secretKey: Uint8Array };
	publicKey: string;
	macKey?: Uint8Array<ArrayBuffer>;
}

export async function testDevice(): Promise<TestDevice> {
	const x448 = await X448.generateKeyPair();
	const kem = await MlKem.ML_KEM_1024.generateKeyPair();
	const joined = new Uint8Array(x448.publicKey.length + kem.publicKey.length);
	joined.set(x448.publicKey);
	joined.set(kem.publicKey, x448.publicKey.length);
	return { x448, kem, publicKey: toBase64Url(joined) };
}

/** Finishes the key exchange with the server's answer, as a client does. */
export async function completeDevice(device: TestDevice, ciphertext: string): Promise<void> {
	const { serverX448, kemCiphertext } = splitCiphertext(ciphertext);
	const x448Secret = await X448.sharedSecret(device.x448.secretKey, serverX448);
	const kemSecret = await MlKem.ML_KEM_1024.decapsulate(kemCiphertext, device.kem.secretKey);
	device.macKey = await deriveMacKey(kemSecret, x448Secret, device.x448.publicKey, serverX448, device.kem.publicKey, kemCiphertext);
}

/** The Passky-Proof header for a request, made as a client does. */
export async function proofFor(device: TestDevice, token: string, method: string, path: string, body: string, time = Date.now()): Promise<string> {
	if (!device.macKey) throw new Error("The key exchange has not finished.");
	const seconds = String(Math.floor(time / 1000));
	const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
	const key = await crypto.subtle.importKey("raw", device.macKey, { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
	const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, await proofMessage(method, path, seconds, nonce, token, new TextEncoder().encode(body))));
	return `v1.${seconds}.${nonce}.${toBase64Url(mac)}`;
}

export function entry(overrides: Record<string, string> = {}): Record<string, string> {
	return { website: encryptedValue, username: encryptedValue, password: encryptedValue, message: encryptedValue, ...overrides };
}

/** With `bindDevices`, every sign in binds the session to a new device key, and its requests are signed. */
export function v1Client(fixture: Fixture, { bindDevices = false } = {}) {
	const devices = new Map<string, TestDevice>();

	async function request(method: string, path: string, options: RequestOptions = {}): Promise<V1Response> {
		const headers = new Headers(options.headers);
		headers.set("x-real-ip", options.ip ?? "198.51.100.7");
		if (options.token) headers.set("authorization", `Bearer ${options.token}`);

		let payload: string | undefined = options.raw;
		if (options.body !== undefined) {
			headers.set("content-type", "application/json");
			payload = JSON.stringify(options.body);
		}
		const device = options.token ? devices.get(options.token) : undefined;
		if (device && options.token && !options.unsigned) {
			headers.set("passky-proof", await proofFor(device, options.token, method, path.slice(1), payload ?? "", options.signedAt));
		}

		const response = await fixture.app.handle(
			new Request(`http://passky.test/api/v1${path}`, { method, headers, ...(payload === undefined ? {} : { body: payload }) }),
		);
		const text = await response.text();

		return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
	}

	function expectFailure(response: V1Response, status: number, code: string): Record<string, any> {
		expect({ status: response.status, code: response.body?.error?.code }).toEqual({ status, code });
		expect(typeof response.body.error.message).toBe("string");

		return response.body.error;
	}

	async function register(username = "testuser", password = clientHash): Promise<void> {
		const response = await request("POST", "/accounts", { body: { username, email: `${username}@example.com`, password, kdf } });
		expect(response.status).toBe(201);
	}

	async function signIn(username = "testuser", password = clientHash, extra: Record<string, unknown> = {}): Promise<string> {
		const device = bindDevices ? await testDevice() : undefined;
		const response = await request("POST", "/sessions", { body: { username, password, ...(device ? { deviceKey: device.publicKey } : {}), ...extra } });
		expect(response.status).toBe(201);
		if (device) {
			await completeDevice(device, response.body.deviceCiphertext);
			devices.set(response.body.token, device);
		}

		return response.body.token;
	}

	/** Signs in with a new device key and signs that session's requests from now on. */
	async function signInBound(
		username = "testuser",
		password = clientHash,
		extra: Record<string, unknown> = {},
	): Promise<{ token: string; device: TestDevice; body: any }> {
		const device = await testDevice();
		const response = await request("POST", "/sessions", { body: { username, password, deviceKey: device.publicKey, ...extra } });
		expect(response.status).toBe(201);
		await completeDevice(device, response.body.deviceCiphertext);
		devices.set(response.body.token, device);

		return { token: response.body.token, device, body: response.body };
	}

	/** Signs the requests of a token, for example one a password change returned. */
	function bind(token: string, device: TestDevice): void {
		devices.set(token, device);
	}

	async function signedInAccount(username = "testuser", password = clientHash): Promise<string> {
		await register(username, password);

		return signIn(username, password);
	}

	return { request, expectFailure, register, signIn, signInBound, bind, signedInAccount };
}
