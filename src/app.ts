import { Web, type Context, type Middleware } from "@rabbit-company/web";
import { bodyLimit } from "@rabbit-company/web-middleware/body-limit";
import { burrowgateOrigin } from "@rabbit-company/web-middleware/burrowgate";
import { cors } from "@rabbit-company/web-middleware/cors";
import { createWebLogger, logger } from "@rabbit-company/web-middleware/logger";

import { WebAuthn, type WebAuthnOptions } from "@rabbit-company/webauthn";

import { Admin } from "./admin/index.ts";
import type { Api } from "./api/context.ts";
import { API_PREFIX, apiFailure, installApi, withContextHeaders } from "./api/index.ts";
import { ApiError } from "./api/http.ts";
import { Limiter } from "./api/limits.ts";
import { SecondFactorGuard } from "./second-factor-guard.ts";
import { SessionStore } from "./api/session-store.ts";
import { Cache } from "./cache.ts";
import { clientIpMiddleware, parseReverseProxy, resolveReverseProxy } from "./client-ip.ts";
import { config } from "./config.ts";
import type { Database } from "./database.ts";
import { legacyResponse } from "./errors.ts";
import { LegacyApi, type LegacyApiOptions } from "./legacy-api.ts";
import type { Maintenance } from "./maintenance.ts";
import { metricsRegistry, observeRequest } from "./metrics.ts";
import { constantTimeEqual } from "./security.ts";
import { TokenStore } from "./tokens.ts";

interface AppState extends Record<string, unknown> {
	requestId?: string;
	passkyUser?: string;
}

interface BurrowGateOptions {
	secret: string;
	reportUsernames: boolean;
}

const apiSecurityHeaders = {
	"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"Referrer-Policy": "no-referrer",
	"Permissions-Policy": "interest-cohort=()",
} as const;

const unsignedPaths = new Set(["/health", "/metrics"]);

function basicCredentials(request: Request): {
	username: string | null;
	password: string | null;
} {
	const authorization = request.headers.get("authorization");
	if (!authorization?.toLowerCase().startsWith("basic ")) return { username: null, password: null };

	try {
		const decoded = atob(authorization.slice(6));
		const separator = decoded.indexOf(":");

		if (separator < 0) return { username: null, password: null };

		return {
			username: decoded.slice(0, separator),
			password: decoded.slice(separator + 1),
		};
	} catch {
		return { username: null, password: null };
	}
}

function clientIp(ctx: Context<AppState>): string {
	return ctx.clientIp ?? "0.0.0.0";
}

async function requestFields(request: Request, rawBody: string): Promise<URLSearchParams> {
	const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

	if (contentType.includes("application/x-www-form-urlencoded")) return new URLSearchParams(rawBody);

	if (contentType.includes("multipart/form-data")) {
		const form = await request.clone().formData();
		const fields = new URLSearchParams();

		for (const [name, value] of form) {
			if (typeof value === "string") fields.append(name, value);
		}

		return fields;
	}

	return new URLSearchParams();
}

function createClientIpMiddleware(burrowgate: BurrowGateOptions): Middleware<AppState> {
	const mode = resolveReverseProxy(parseReverseProxy(config.proxy.mode), burrowgate.secret !== "");
	if (mode === "burrowgate") {
		return burrowgateOrigin<AppState>({
			secret: burrowgate.secret,
			skip: (ctx) => unsignedPaths.has(new URL(ctx.req.url).pathname),
			onFailure: (ctx) => ctx.json(legacyResponse(999), 403, apiSecurityHeaders),
			...(burrowgate.reportUsernames ? { originUser: (ctx: Context<AppState>) => ctx.get("passkyUser") } : {}),
		});
	}

	return clientIpMiddleware<AppState>({
		mode,
		trustedProxies: config.proxy.trustedProxies,
		listed: config.proxy.listed,
	});
}

function createLoggerMiddleware(): Middleware<AppState> {
	if (!config.logging.lokiUrl) {
		return logger<AppState>({
			preset: config.logging.preset,
			excludePaths: ["/health", "/metrics"],
			logRequestBody: false,
			logResponseBody: false,
		});
	}

	const webLogger = createWebLogger({
		console: true,
		loki: {
			url: config.logging.lokiUrl,
			labels: { application: "passky-server" },
			...(config.logging.lokiUsername && config.logging.lokiPassword
				? {
						basicAuth: {
							username: config.logging.lokiUsername,
							password: config.logging.lokiPassword,
						},
					}
				: {}),
		},
	});

	return logger<AppState>({
		logger: webLogger,
		preset: config.logging.preset,
		excludePaths: ["/health", "/metrics"],
		logRequestBody: false,
		logResponseBody: false,
	});
}

export interface AppOptions {
	burrowgate?: Partial<BurrowGateOptions>;
	legacyApi?: LegacyApiOptions;
	logging?: boolean;
	api?: {
		limiterEnabled?: boolean;
		webauthn?: WebAuthnOptions | null;
	};
}

export const DESKTOP_APP_ORIGIN = "passky-app://desktop";

export function configuredWebAuthn(): WebAuthnOptions | null {
	const { rpId, rpName, origins } = config.webauthn;
	if (!rpId) return null;

	return { rpId, rpName, origins: origins.length > 0 ? [...origins] : [`https://${rpId}`, DESKTOP_APP_ORIGIN] };
}

function isApiPath(ctx: Context<AppState>): boolean {
	const path = new URL(ctx.req.url).pathname;
	return path === API_PREFIX || path.startsWith(`${API_PREFIX}/`);
}

export function createApp(
	database: Database,
	maintenance: Maintenance,
	options: AppOptions = {},
): {
	app: Web<AppState>;
	legacyApi: LegacyApi;
	api: Api;
} {
	const app = new Web<AppState>();
	const cache = new Cache();
	const tokens = new TokenStore(cache);
	if (config.secret && config.secret.length < 32) throw new Error("SERVER_SECRET must contain at least 32 characters when set.");
	if ((config.redis.url || Bun.env.REDIS_HOST) && !config.secret) console.warn("SERVER_SECRET is unset. Sessions using Redis will end after a server restart.");
	const webauthnOptions = options.api?.webauthn === undefined ? configuredWebAuthn() : options.api.webauthn;
	const api: Api = {
		database,
		tokens,
		cache,
		sessions: new SessionStore(cache, Date.now, config.secret || undefined),
		limiter: new Limiter(options.api?.limiterEnabled ?? config.limiter.enabled),
		webauthn: webauthnOptions ? new WebAuthn(webauthnOptions) : null,
		secondFactors: new SecondFactorGuard(cache),
	};
	const legacyApi = new LegacyApi(database, maintenance, tokens, options.legacyApi ?? {}, api.secondFactors);
	const admin = new Admin(database, maintenance, tokens);

	app.use(
		createClientIpMiddleware({
			secret: options.burrowgate?.secret ?? config.burrowgate.originSecret,
			reportUsernames: options.burrowgate?.reportUsernames ?? config.burrowgate.reportUsernames,
		}),
	);
	if (options.logging !== false) app.use(createLoggerMiddleware());
	app.use(bodyLimit<AppState>({ maxSize: 12 * 1024 * 1024 }));
	app.use(
		cors<AppState>({
			origin: "*",
			allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
			allowHeaders: ["Authorization", "Content-Type", "Passky-Proof"],
			exposeHeaders: ["Retry-After", "Location"],
		}),
	);
	app.use(async (ctx, next) => {
		const started = performance.now();
		const response = await next();
		const status = response?.status ?? ctx.res?.status ?? 200;

		observeRequest(ctx.req.method, new URL(ctx.req.url).pathname, status, (performance.now() - started) / 1_000);

		return response;
	});

	const legacyHandler: Middleware<AppState> = async (ctx) => {
		const url = new URL(ctx.req.url);
		const action = url.searchParams.get("action");

		if (!action) return admin.page(ctx);

		const rawBody = ctx.req.method === "GET" || ctx.req.method === "HEAD" ? "" : await ctx.req.clone().text();
		const fields = await requestFields(ctx.req, rawBody);
		const credentials = basicCredentials(ctx.req);
		const response = await legacyApi.handle({
			action,
			...credentials,
			fields,
			rawBody,
			clientIp: clientIp(ctx),
			onAuthenticated: (username) => ctx.set("passkyUser", username),
		});

		return ctx.json(response, 200, apiSecurityHeaders);
	};

	app.get("/", legacyHandler);
	app.post("/", legacyHandler);
	app.options("/", () => new Response(null, { status: 204, headers: apiSecurityHeaders }));
	app.get("/index.php", legacyHandler);
	app.post("/index.php", legacyHandler);
	app.options("/index.php", () => new Response(null, { status: 204, headers: apiSecurityHeaders }));

	admin.install(app);
	installApi(app, api);

	app.get("/health", (ctx) => ctx.json({ status: "success" }, 200, apiSecurityHeaders));
	app.get("/metrics", (ctx) => {
		if (!config.metrics.enabled) return ctx.text("Not Found", 404, apiSecurityHeaders);

		if (config.metrics.token) {
			const supplied = ctx.req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
			if (!constantTimeEqual(supplied, config.metrics.token)) {
				return ctx.text("Unauthorized", 401, {
					...apiSecurityHeaders,
					"WWW-Authenticate": "Bearer",
				});
			}
		}

		return ctx.text(metricsRegistry.metricsText(), 200, {
			...apiSecurityHeaders,
			"Content-Type": metricsRegistry.contentType,
		});
	});

	app.onNotFound((ctx) => {
		if (isApiPath(ctx)) {
			ctx.header("Access-Control-Allow-Origin", "*");
			ctx.header("Access-Control-Expose-Headers", "Retry-After, Location");
			return withContextHeaders(ctx, apiFailure(new ApiError(404, "NOT_FOUND", "This endpoint does not exist. See /api/v1/openapi.json.")));
		}
		return ctx.json(legacyResponse(404), 404, apiSecurityHeaders);
	});
	app.onError((error, ctx) => (isApiPath(ctx) ? apiFailure(error) : ctx.json(legacyResponse(505), 500, apiSecurityHeaders)));

	return { app, legacyApi, api };
}
