import { hashClientPassword, passwordNeedsRehash, verifyClientPassword } from "../security.ts";
import type { UserRow } from "../types.ts";
import type { Api } from "./context.ts";
import { clientHash } from "./fields.ts";
import { ApiError } from "./http.ts";
import type { Input } from "./input.ts";

let decoyHash: Promise<string> | null = null;

export async function verifyLogin(api: Api, user: UserRow | null, password: string): Promise<UserRow> {
	if (!user) {
		decoyHash ??= hashClientPassword("0".repeat(128));
		await verifyClientPassword(password, await decoyHash);
		throw new ApiError(401, "INVALID_CREDENTIALS", "The username or password is incorrect.");
	}

	if (!(await verifyClientPassword(password, user.password))) throw new ApiError(401, "INVALID_CREDENTIALS", "The username or password is incorrect.");

	if (passwordNeedsRehash(user.password)) await api.database.updateUserPassword(user.username, await hashClientPassword(password));

	return user;
}

export async function confirmPassword(api: Api, user: UserRow, input: Input): Promise<void> {
	api.limiter.check("sensitive", `user:${user.username}`);

	if (!(await verifyClientPassword(clientHash(input), user.password))) throw new ApiError(403, "INVALID_PASSWORD", "The master password is incorrect.");
}
