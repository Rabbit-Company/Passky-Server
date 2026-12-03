export const errorMessages = {
	0: "Successful",
	1: "Username is invalid!",
	2: "Password is incorrect!",
	3: "Something went wrong while inserting data to the database!",
	4: "Username is already registered!",
	5: "Password must be encrypted with a hashing function that output 128 character long string!",
	6: "Email is invalid!",
	8: "You do not have any saved password.",
	10: "User does not own this password!",
	11: "Something went wrong while deleting data from database!",
	12: "Username must be 6 to 30 characters long, and may only contain letters, numbers and dots!",
	13: "Something went wrong while updating data in database!",
	14: "Json is invalid!",
	15: "This server cannot accept more users!",
	16: "You have reached the maximum amount of stored passwords!",
	17: "Account with this email does not exist!",
	19: "OTP is incorrect!",
	20: "You can only link up to 5 Yubikeys!",
	21: "This Yubikey is already linked with your account.",
	23: "Provided Yubikey OTP is invalid!",
	24: "Yubikey with provided ID is not linked to your account.",
	25: "Token is incorrect!",
	26: "Two-factor authentication is already enabled.",
	27: "Two-factor authentication is not enabled.",
	28: "Mail is not enabled on this server.",
	29: "License key is invalid!",
	30: "This license key has already been used.",
	31: "Report has not been generated yet.",
	32: "Reports are disabled on this server.",
	33: "Statistics are disabled on this server.",
	34: "Passwords have changed on another device. Refresh them and try again.",
	35: "Key derivation parameters are invalid!",
	36: "This vault contains SSH or PGP keys. Update Passky to change the master password.",
	37: "This vault is protected by a newer Passky app. Update Passky to save changes.",
	300: "Website needs to be encrypted with XChaCha20.",
	301: "Username needs to be encrypted with XChaCha20.",
	302: "Password needs to be encrypted with XChaCha20.",
	303: "Message needs to be encrypted with XChaCha20.",
	304: "Folder needs to be encrypted with XChaCha20.",
	305: "Favorite needs to be encrypted with XChaCha20.",
	306: "One time password secret needs to be encrypted with XChaCha20.",
	307: "Item type needs to be encrypted with XChaCha20.",
	308: "Item content needs to be encrypted with XChaCha20.",
	400: "Action was not provided in GET!",
	401: "Action is invalid!",
	403: "You did not provide all required values in POST.",
	404: "Can not connect into API.",
	429: "You are sending too many requests! Please wait before executing this action again.",
	505: "Something went wrong while connecting to the database!",
	506: "Something went wrong while connecting to the mail server!",
	999: "You do NOT have permission to use this endpoint.",
} as const;

export type LegacyErrorCode = keyof typeof errorMessages;

export type LegacyResponse = Record<string, unknown> & {
	error: LegacyErrorCode;
	info: string;
};

export function legacyResponse(error: LegacyErrorCode, data: Record<string, unknown> = {}): LegacyResponse {
	return {
		...data,
		error,
		info: errorMessages[error],
	};
}
