import { expect } from "bun:test";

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
}

export function entry(overrides: Record<string, string> = {}): Record<string, string> {
	return { website: encryptedValue, username: encryptedValue, password: encryptedValue, message: encryptedValue, ...overrides };
}

export function v1Client(fixture: Fixture) {
	async function request(method: string, path: string, options: RequestOptions = {}): Promise<V1Response> {
		const headers = new Headers(options.headers);
		headers.set("x-real-ip", options.ip ?? "198.51.100.7");
		if (options.token) headers.set("authorization", `Bearer ${options.token}`);

		let payload: string | undefined = options.raw;
		if (options.body !== undefined) {
			headers.set("content-type", "application/json");
			payload = JSON.stringify(options.body);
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
		const response = await request("POST", "/sessions", { body: { username, password, ...extra } });
		expect(response.status).toBe(201);

		return response.body.token;
	}

	async function signedInAccount(username = "testuser", password = clientHash): Promise<string> {
		await register(username, password);

		return signIn(username, password);
	}

	return { request, expectFailure, register, signIn, signedInAccount };
}
