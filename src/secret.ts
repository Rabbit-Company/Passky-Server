// SERVER_SECRET is never used as a key itself. Every use gets its own key, derived with HKDF-SHA-512 under its own
// label, so a key for one purpose tells nothing about the others and new uses can be added without touching old ones.

/** What a key derived from the server secret is for. */
export type SecretPurpose = "session-ip" | "session-device-key";

const encoder = new TextEncoder();

/** A random secret for a server started without SERVER_SECRET. Whatever it protects ends with the process. */
export function randomSecret(): string {
	return [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Derives the `length` byte key for `purpose` from the server secret. */
export async function deriveKey(secret: string, purpose: SecretPurpose, length: number): Promise<Uint8Array<ArrayBuffer>> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveBits"]);
	const bits = await crypto.subtle.deriveBits(
		{ name: "HKDF", hash: "SHA-512", salt: encoder.encode("passky-server-secret-v1"), info: encoder.encode(`passky-${purpose}-v1`) },
		key,
		length * 8,
	);
	return new Uint8Array(bits);
}
