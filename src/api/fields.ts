import { isClientHashValid, isEncryptedFieldValid, isKdfValid, isUsernameValid } from "../security.ts";
import type { EntryTimes, VaultIndexUpdate } from "../types.ts";
import { Input, invalid } from "./input.ts";

export const entryFields = {
	website: 255,
	username: 255,
	password: 255,
	message: 10_000,
	folder: 255,
	favorite: 255,
	otp: 1_024,
	kind: 255,
	data: 140_000,
} as const;

export type EntryField = keyof typeof entryFields;

const requiredEntryFields: EntryField[] = ["website", "username", "password", "message"];

export const passwordMessage = "password must be the 128 character hash derived from the master password.";

export function username(input: Input, field = "username"): string {
	return input.string(field, isUsernameValid, `${field} must be 6 to 30 letters, numbers, dots or underscores.`).toLowerCase();
}

export function clientHash(input: Input, field = "password"): string {
	return input.string(
		field,
		isClientHashValid,
		field === "password" ? passwordMessage : `${field} must be the 128 character hash derived from the master password.`,
	);
}

export function kdf(input: Input): string {
	return input.string("kdf", isKdfValid, "kdf must be an Argon2id parameter string within the server limits.");
}

function encrypted(input: Input, field: EntryField): string | undefined {
	const maximum = entryFields[field];
	const message = `${field} must be an encrypted value of at most ${maximum} characters.`;
	const optional = !requiredEntryFields.includes(field);

	return input.optionalString(field, (value) => (optional && value === "") || isEncryptedFieldValid(value, maximum), message);
}

export function entry(data: Record<string, unknown>, prefix = ""): Record<EntryField, string> {
	const values = submittedEntry(data, prefix);

	return { ...values, kind: values.kind ?? "", data: values.data ?? "" };
}

export function submittedEntry(
	data: Record<string, unknown>,
	prefix = "",
): Omit<Record<EntryField, string>, "kind" | "data"> & { kind: string | undefined; data: string | undefined } {
	const input = new Input(data, prefix);
	const values = Object.fromEntries(Object.keys(entryFields).map((field) => [field, encrypted(input, field as EntryField)])) as Partial<
		Record<EntryField, string>
	>;

	for (const field of requiredEntryFields) {
		if (values[field] === undefined) input.string(field, () => false, `${field} is required.`);
	}

	return {
		website: values.website!,
		username: values.username!,
		password: values.password!,
		message: values.message!,
		folder: values.folder ?? "",
		favorite: values.favorite ?? "",
		otp: values.otp ?? "",
		kind: values.kind,
		data: values.data,
	};
}

export function entryChanges(data: Record<string, unknown>, prefix = ""): Partial<Record<EntryField, string>> {
	const input = new Input(data, prefix);
	const changes: Partial<Record<EntryField, string>> = {};

	for (const field of Object.keys(entryFields) as EntryField[]) {
		const value = encrypted(input, field);
		if (value !== undefined) changes[field] = value;
	}

	return changes;
}

const EARLIEST_TIME = Date.UTC(2000, 0, 1);
/** How far ahead of the server's clock a device's clock may be. */
const CLOCK_SKEW = 24 * 60 * 60_000;

function importedTime(input: Input, field: string): number | undefined {
	const value = input.optionalString(
		field,
		(text) => {
			const time = Date.parse(text);
			return /^\d{4}-\d{2}-\d{2}T/.test(text) && Number.isFinite(time) && time >= EARLIEST_TIME && time <= Date.now() + CLOCK_SKEW;
		},
		`${field} must be an ISO 8601 time between the year 2000 and now.`,
	);
	return value === undefined ? undefined : Date.parse(value);
}

export function importedTimes(data: Record<string, unknown>, prefix = ""): EntryTimes | undefined {
	const input = new Input(data, prefix);
	const created = importedTime(input, "createdAt");
	const updated = importedTime(input, "updatedAt");
	const passwordChanged = importedTime(input, "passwordChangedAt");
	if (created === undefined && updated === undefined && passwordChanged === undefined) return undefined;

	const start = created ?? Math.min(...[updated, passwordChanged].filter((time): time is number => time !== undefined));
	return { created: start, updated: Math.max(updated ?? start, start), passwordChanged: Math.max(passwordChanged ?? start, start) };
}

const INDEX_MAXIMUM = 8_000_000;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The encrypted vault index sent with a change, and the revision the client based the change on. Clients store times
 * as part of each item's hash in the index, so the server stores the times they send exactly as sent.
 */
export function vaultIndex(input: Input, required = false): VaultIndexUpdate | undefined {
	const value = required ? input.object("index") : input.optionalObject("index");
	if (!value) return undefined;

	const index = new Input(value, "index.");
	const data = index.string("data", (text) => text.length <= INDEX_MAXIMUM && BASE64.test(text), "data must be the encrypted vault index.");
	if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 0)
		throw invalid("index.revision", "revision must be the index revision this change is based on.");

	return { data, revision: value.revision as number };
}

export function items(input: Input, field: string, maximum: number): Record<string, unknown>[] {
	return input.array(field, maximum).map((item, index) => {
		if (!item || typeof item !== "object" || Array.isArray(item)) input.string(`${field}[${index}]`, () => false, `${field}[${index}] must be an object.`);
		return item as Record<string, unknown>;
	});
}

export function passwordId(value: string | undefined): number | null {
	return value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : null;
}
