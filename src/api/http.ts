import type { Context } from "@rabbit-company/web";

export const securityHeaders = {
	"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
	"Cache-Control": "no-store",
} as const;

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly details: Record<string, unknown> = {},
		readonly headers: Record<string, string> = {},
	) {
		super(message);
	}
}

export function respond(status: number, body?: unknown, headers: Record<string, string> = {}): Response {
	if (body === undefined) return new Response(null, { status, headers: { ...securityHeaders, ...headers } });

	return new Response(JSON.stringify(body), { status, headers: { ...securityHeaders, "Content-Type": "application/json", ...headers } });
}

export function failure(error: ApiError): Response {
	const details = Object.keys(error.details).length > 0 ? error.details : undefined;

	return respond(error.status, { error: { code: error.code, message: error.message, ...(details ? { details } : {}) } }, error.headers);
}

export async function readBody(ctx: Context): Promise<Record<string, unknown>> {
	const type = ctx.req.headers.get("content-type")?.toLowerCase() ?? "";
	if (!type.startsWith("application/json")) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the request body as application/json.");

	let parsed: unknown;
	try {
		parsed = await ctx.req.json();
	} catch {
		throw new ApiError(400, "INVALID_JSON", "The request body is not valid JSON.");
	}

	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ApiError(400, "INVALID_JSON", "The request body must be a JSON object.");

	return parsed as Record<string, unknown>;
}
