import { concatBytes, fromBase64Url, plain, toBase64Url } from "./base64url.ts";
import type { AuthenticationResponseJSON, CreationOptionsJSON, RegistrationResponseJSON, RequestOptionsJSON } from "@rabbit-company/webauthn";

type Cbor = number | string | Uint8Array | boolean | Cbor[] | Map<Cbor, Cbor>;

function head(major: number, length: number): Uint8Array {
	if (length < 24) return Uint8Array.of((major << 5) | length);
	if (length < 0x100) return Uint8Array.of((major << 5) | 24, length);
	if (length < 0x10000) return Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff);
	return Uint8Array.of((major << 5) | 26, length >>> 24, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff);
}

export function encodeCbor(value: Cbor): Uint8Array {
	if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
	if (typeof value === "boolean") return Uint8Array.of(value ? 0xf5 : 0xf4);
	if (typeof value === "string") {
		const bytes = new TextEncoder().encode(value);
		return concatBytes(head(3, bytes.length), bytes);
	}
	if (value instanceof Uint8Array) return concatBytes(head(2, value.length), value);
	if (Array.isArray(value)) return concatBytes(head(4, value.length), ...value.map(encodeCbor));
	return concatBytes(head(5, value.size), ...[...value].flatMap(([key, item]) => [encodeCbor(key), encodeCbor(item)]));
}

export function rawToDer(raw: Uint8Array): Uint8Array {
	const size = raw.length / 2;
	const integer = (bytes: Uint8Array) => {
		let start = 0;
		while (start < bytes.length - 1 && bytes[start] === 0) start++;
		const trimmed = bytes.subarray(start);
		const value = trimmed[0]! & 0x80 ? concatBytes(Uint8Array.of(0), trimmed) : trimmed;
		return concatBytes(Uint8Array.of(0x02, value.length), value);
	};
	const body = concatBytes(integer(raw.subarray(0, size)), integer(raw.subarray(size)));
	return concatBytes(body.length < 0x80 ? Uint8Array.of(0x30, body.length) : Uint8Array.of(0x30, 0x81, body.length), body);
}

export type Algorithm = "ES256" | "ES384" | "EdDSA" | "RS256" | "PS256";

const algorithmIds: Record<Algorithm, number> = { ES256: -7, ES384: -35, EdDSA: -8, RS256: -257, PS256: -37 };

async function sha256(data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest("SHA-256", plain(data)));
}

export interface Tampering {
	type?: string;
	challenge?: string;
	origin?: string;
	crossOrigin?: boolean;
	rpId?: string;
	flags?: number;
	signCount?: number;
	trailing?: boolean;
	signature?: (signature: Uint8Array) => Uint8Array;
	userHandle?: string | null;
}

export class SoftwareAuthenticator {
	signCount = 0;
	readonly credentialId = crypto.getRandomValues(new Uint8Array(32));
	private keys!: CryptoKeyPair;
	private cose!: Map<Cbor, Cbor>;

	private constructor(
		readonly algorithm: Algorithm,
		readonly origin: string,
		readonly counter: boolean,
	) {}

	static async create(
		algorithm: Algorithm = "ES256",
		origin = "https://vault.passky.org",
		{ counter = true, rsaBits = 2048 } = {},
	): Promise<SoftwareAuthenticator> {
		const authenticator = new SoftwareAuthenticator(algorithm, origin, counter);
		await authenticator.generate(rsaBits);
		return authenticator;
	}

	private async generate(rsaBits: number): Promise<void> {
		const id = algorithmIds[this.algorithm];

		if (this.algorithm === "ES256" || this.algorithm === "ES384") {
			const curve = this.algorithm === "ES256" ? "P-256" : "P-384";
			this.keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: curve }, true, ["sign", "verify"])) as CryptoKeyPair;
			const jwk = await crypto.subtle.exportKey("jwk", this.keys.publicKey);
			this.cose = new Map<Cbor, Cbor>([
				[1, 2],
				[3, id],
				[-1, curve === "P-256" ? 1 : 2],
				[-2, fromBase64Url(jwk.x!)],
				[-3, fromBase64Url(jwk.y!)],
			]);
		} else if (this.algorithm === "EdDSA") {
			this.keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
			const raw = new Uint8Array(await crypto.subtle.exportKey("raw", this.keys.publicKey));
			this.cose = new Map<Cbor, Cbor>([
				[1, 1],
				[3, id],
				[-1, 6],
				[-2, raw],
			]);
		} else {
			const name = this.algorithm === "RS256" ? "RSASSA-PKCS1-v1_5" : "RSA-PSS";
			this.keys = (await crypto.subtle.generateKey({ name, modulusLength: rsaBits, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256" }, true, [
				"sign",
				"verify",
			])) as CryptoKeyPair;
			const jwk = await crypto.subtle.exportKey("jwk", this.keys.publicKey);
			this.cose = new Map<Cbor, Cbor>([
				[1, 3],
				[3, id],
				[-1, fromBase64Url(jwk.n!)],
				[-2, fromBase64Url(jwk.e!)],
			]);
		}
	}

	coseKey(): Map<Cbor, Cbor> {
		return this.cose;
	}

	private async authenticatorData(rpId: string, flags: number, signCount: number, attested: Uint8Array | null, trailing: boolean): Promise<Uint8Array> {
		const count = Uint8Array.of(signCount >>> 24, (signCount >> 16) & 0xff, (signCount >> 8) & 0xff, signCount & 0xff);
		return concatBytes(
			await sha256(new TextEncoder().encode(rpId)),
			Uint8Array.of(flags),
			count,
			attested ?? new Uint8Array(),
			trailing ? Uint8Array.of(0) : new Uint8Array(),
		);
	}

	private clientData(type: string, challenge: string, tampering: Tampering): Uint8Array {
		return new TextEncoder().encode(
			JSON.stringify({
				type: tampering.type ?? type,
				challenge: tampering.challenge ?? challenge,
				origin: tampering.origin ?? this.origin,
				crossOrigin: tampering.crossOrigin ?? false,
			}),
		);
	}

	private async sign(data: Uint8Array): Promise<Uint8Array> {
		if (this.algorithm === "ES256" || this.algorithm === "ES384") {
			const raw = new Uint8Array(
				await crypto.subtle.sign({ name: "ECDSA", hash: this.algorithm === "ES256" ? "SHA-256" : "SHA-384" }, this.keys.privateKey, plain(data)),
			);
			return rawToDer(raw);
		}
		if (this.algorithm === "EdDSA") return new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, this.keys.privateKey, plain(data)));
		if (this.algorithm === "PS256") return new Uint8Array(await crypto.subtle.sign({ name: "RSA-PSS", saltLength: 32 }, this.keys.privateKey, plain(data)));
		return new Uint8Array(await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, this.keys.privateKey, plain(data)));
	}

	async register(options: CreationOptionsJSON, tampering: Tampering = {}): Promise<RegistrationResponseJSON> {
		const aaguid = new Uint8Array(16).fill(0xab);
		const attested = concatBytes(
			aaguid,
			Uint8Array.of(this.credentialId.length >> 8, this.credentialId.length & 0xff),
			this.credentialId,
			encodeCbor(this.cose),
		);
		const authData = await this.authenticatorData(
			tampering.rpId ?? options.rp.id,
			tampering.flags ?? 0x45,
			tampering.signCount ?? this.signCount,
			attested,
			tampering.trailing ?? false,
		);
		const id = toBase64Url(this.credentialId);

		return {
			id,
			rawId: id,
			type: "public-key",
			response: {
				clientDataJSON: toBase64Url(this.clientData("webauthn.create", options.challenge, tampering)),
				attestationObject: toBase64Url(
					encodeCbor(
						new Map<Cbor, Cbor>([
							["fmt", "none"],
							["attStmt", new Map()],
							["authData", authData],
						]),
					),
				),
				transports: ["usb", "nfc", "carrier-pigeon"],
			},
			clientExtensionResults: {},
		};
	}

	async authenticate(options: RequestOptionsJSON, tampering: Tampering = {}): Promise<AuthenticationResponseJSON> {
		if (this.counter) this.signCount++;
		const authData = await this.authenticatorData(
			tampering.rpId ?? options.rpId,
			tampering.flags ?? 0x05,
			tampering.signCount ?? this.signCount,
			null,
			tampering.trailing ?? false,
		);
		const clientData = this.clientData("webauthn.get", options.challenge, tampering);
		const signature = await this.sign(concatBytes(authData, await sha256(clientData)));
		const id = toBase64Url(this.credentialId);

		return {
			id,
			rawId: id,
			type: "public-key",
			response: {
				clientDataJSON: toBase64Url(clientData),
				authenticatorData: toBase64Url(authData),
				signature: toBase64Url(tampering.signature ? tampering.signature(signature) : signature),
				userHandle: tampering.userHandle === undefined ? null : tampering.userHandle,
			},
			clientExtensionResults: {},
		};
	}
}
