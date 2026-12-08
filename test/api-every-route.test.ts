import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { clientHash, createFixture, encryptedValue, type Fixture } from "./helpers.ts";

const { API_PREFIX, routes } = await import("../src/api/index.ts");
import { entry, v1Client } from "./support/v1.ts";

const publicRoutes = new Set([
	"get /server",
	"get /openapi.json",
	"get /accounts/:username/kdf",
	"post /accounts",
	"post /accounts/username-reminder",
	"post /sessions",
]);
const relyingParty = { rpId: "vault.passky.org", rpName: "Passky", origins: ["https://vault.passky.org"] };

let fixture: Fixture;
let api: ReturnType<typeof v1Client>;
let owner: string;
let intruder: string;
let ownersItem: number;
let accounts = 0;

async function freshAccount(): Promise<string> {
	accounts += 1;
	return api.signedInAccount(`fuzzuser${accounts}`);
}

const pathFor = (path: string) => path.replace(":username", "testuser").replace(":id", String(ownersItem ?? 1));
const signedRoutes = routes.filter(([method, path]) => !publicRoutes.has(`${method} ${path}`));

const nastyBodies: unknown[] = [
	{},
	{ password: 1, username: [], email: {}, kdf: null, otp: true, code: 123456, name: { toString: "x" }, passwords: "all" },
	{ password: "a".repeat(100_000), name: "x".repeat(100_000), passwords: Array.from({ length: 5 }, () => "x") },
	{ __proto__: { admin: true }, constructor: { prototype: { polluted: true } }, password: clientHash },
	{ passwords: [{ id: -1, ...entry() }, { id: "1", ...entry() }, null, [], { id: 1e300 }] },
	{ website: encryptedValue, username: encryptedValue, password: "has space in it but long enough to pass length", message: encryptedValue },
	{ credential: { id: 1, rawId: null, response: { clientDataJSON: "%%%", attestationObject: [] } }, name: "Key", password: clientHash },
	{ securityKey: { rawId: "AAAA", response: "nothing" }, otp: "x".repeat(44), backupCode: "x".repeat(32) },
];

beforeAll(async () => {
	fixture = await createFixture({ limiterEnabled: false }, { api: { limiterEnabled: false, webauthn: relyingParty } });
	// Device-bound sessions run every route through the proof check. Plain sessions are covered by the other tests.
	api = v1Client(fixture, { bindDevices: true });
	owner = await api.signedInAccount("testuser");
	intruder = await api.signedInAccount("intruder");
	ownersItem = (await api.request("POST", "/passwords", { token: owner, body: entry() })).body.id;
});

afterAll(async () => {
	await fixture.close();
});

describe("every signed in route", () => {
	test("is covered by this file", () => {
		expect(signedRoutes.length).toBe(routes.length - publicRoutes.size);
		for (const key of publicRoutes) expect(routes.some(([method, path]) => `${method} ${path}` === key)).toBe(true);
	});

	for (const [method, path] of signedRoutes) {
		test(`${method.toUpperCase()} ${path} refuses missing, malformed and revoked tokens`, async () => {
			const target = pathFor(path);
			const revoked = await freshAccount();
			await api.request("DELETE", "/sessions/current", { token: revoked });

			for (const headers of [
				{},
				{ authorization: "Bearer" },
				{ authorization: "Basic dGVzdDp0ZXN0" },
				{ authorization: `Bearer ${"A".repeat(43)}` },
				{ authorization: `Bearer ${owner}x` },
				{ authorization: `bearer  ${revoked}` },
			]) {
				const response = await api.request(method.toUpperCase(), target, { headers, body: { password: clientHash } });
				api.expectFailure(response, 401, "UNAUTHORIZED");
				expect(response.headers.get("www-authenticate")).toBe("Bearer");
			}
		});

		test(`${method.toUpperCase()} ${path} never fails on the server for strange input`, async () => {
			const target = pathFor(path);
			const token = await freshAccount();

			for (const body of nastyBodies) {
				const response = await api.request(method.toUpperCase(), target, { token, body });
				if (response.status === 401) break;
				expect([200, 201, 204, 400, 403, 404, 409, 413, 415, 422], JSON.stringify(body).slice(0, 80)).toContain(response.status);
				expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
				expect(response.headers.get("cache-control")).toBe("no-store");
			}

			for (const raw of ["", "{", "[]", "null", '"text"', '{"a":}']) {
				const response = await api.request(method.toUpperCase(), target, { token, raw, headers: { "content-type": "application/json" } });
				expect(response.status).toBeLessThan(500);
			}
			expect(
				(await api.request(method.toUpperCase(), target, { token, raw: "password=x", headers: { "content-type": "application/x-www-form-urlencoded" } }))
					.status,
			).toBeLessThan(500);

			expect((await api.request("GET", "/account", { token: owner })).status).toBe(200);
		});
	}
});

describe("another account's items", () => {
	test("cannot be read, changed or deleted", async () => {
		api.expectFailure(await api.request("GET", `/passwords/${ownersItem}`, { token: intruder }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("PUT", `/passwords/${ownersItem}`, { token: intruder, body: entry() }), 404, "NOT_FOUND");
		api.expectFailure(await api.request("DELETE", `/passwords/${ownersItem}`, { token: intruder }), 404, "NOT_FOUND");

		const batch = await api.request("PATCH", "/passwords", { token: intruder, body: { passwords: [{ id: ownersItem, website: "z".repeat(36) }] } });
		expect(batch.status).toBeGreaterThanOrEqual(400);

		expect((await api.request("GET", "/passwords", { token: intruder })).body.passwords).toEqual([]);
		expect((await api.request("DELETE", "/passwords", { token: intruder, body: { password: clientHash } })).status).toBeLessThan(300);

		const kept = await api.request("GET", `/passwords/${ownersItem}`, { token: owner });
		expect(kept.status).toBe(200);
		expect(kept.body.website).toBe(encryptedValue);
	});

	test("are not touched by a master password change on another account", async () => {
		const response = await api.request("PUT", "/account/master-password", {
			token: intruder,
			body: {
				password: clientHash,
				newPassword: "b".repeat(128),
				kdf: "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA",
				passwords: [{ id: ownersItem, ...entry({ website: "y".repeat(36) }) }],
			},
		});
		expect(response.status).toBe(409);
		expect((await api.request("GET", `/passwords/${ownersItem}`, { token: owner })).body.website).toBe(encryptedValue);
	});

	test("survive the other account being deleted", async () => {
		const doomed = await api.signedInAccount("doomeduser");
		expect((await api.request("DELETE", "/account", { token: doomed, body: { password: clientHash } })).status).toBe(204);

		api.expectFailure(await api.request("GET", "/account", { token: doomed }), 401, "UNAUTHORIZED");
		expect((await api.request("GET", `/passwords/${ownersItem}`, { token: owner })).status).toBe(200);
	});
});

describe("public routes", () => {
	for (const key of publicRoutes) {
		const [method, path] = key.split(" ") as [string, string];
		test(`${method.toUpperCase()} ${path} never fails on the server for strange input`, async () => {
			for (const body of nastyBodies) {
				const response = await api.request(method.toUpperCase(), pathFor(path), { body, ip: `203.0.113.${Math.floor(Math.random() * 250)}` });
				expect(response.status === 503 && response.body.error.code === "MAIL_DISABLED" ? 400 : response.status).toBeLessThan(500);
			}
			for (const name of ["a", "%2e%2e", "x".repeat(400), "user%00name", "ÄÖÜ"]) {
				expect((await api.request("GET", `/accounts/${name}/kdf`)).status).toBeLessThan(500);
			}
		});
	}

	test("answer preflight requests from any site without cookies", async () => {
		const response = await fixture.app.handle(
			new Request(`http://passky.test${API_PREFIX}/passwords`, {
				method: "OPTIONS",
				headers: { origin: "https://evil.example", "access-control-request-method": "DELETE" },
			}),
		);
		expect(response.headers.get("access-control-allow-origin")).toBe("*");
		expect(response.headers.get("access-control-allow-credentials")).toBeNull();
	});

	test("send unknown paths to a JSON not found answer", async () => {
		api.expectFailure(await api.request("GET", "/nothing/here"), 404, "NOT_FOUND");
		api.expectFailure(await api.request("GET", "/passwords/../account"), 401, "UNAUTHORIZED");
	});
});
