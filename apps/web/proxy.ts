import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { SESSION_GUARD_COOKIE, verifySessionGuardToken } from "@/lib/session-guard";
import {
  DOCS_API_PATHS,
  HEALTH_PATHS,
  MACHINE_API_PATH_PATTERNS,
  MACHINE_API_PATH_PREFIXES,
  MACHINE_API_PATHS,
  PUBLIC_PATH_PREFIXES,
  PUBLIC_PATHS,
  SELF_AUTHENTICATING_PATHS,
  SELF_AUTHENTICATING_PATH_PATTERNS,
  SERVICE_API_PATH_PREFIXES,
  SERVICE_API_PATHS,
  SERVICE_API_PATH_PATTERNS,
} from "@/lib/proxy-paths";

const SESSION_COOKIE = "spctre_session_id";
const DOCS_HOST = process.env.SPCTRE_DOCS_HOST || "docs.spctre.dev";

function isDocsHost(request: NextRequest): boolean {
  const forwardedHost = firstForwardedHeaderValue(request.headers.get("x-forwarded-host"));
  const host = (forwardedHost ?? request.headers.get("host") ?? "").toLowerCase();
  // Strip port suffix (e.g. "docs.spctre.dev:443") before comparing.
  return host.replace(/:\d+$/, "") === DOCS_HOST;
}

// Paths that already address a docs page on every host.
function isDocsPagePath(pathname: string): boolean {
  return (
    pathname === "/api-docs" || pathname === "/help-docs" || pathname.startsWith("/help-docs/")
  );
}

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.has(pathname) || hasAnyPrefix(pathname, PUBLIC_PATH_PREFIXES);
}

function isServiceApiPath(pathname: string): boolean {
  // These endpoints authenticate via bearer token or are pre-auth bootstrap paths.
  return (
    SERVICE_API_PATHS.has(pathname) ||
    hasAnyPrefix(pathname, SERVICE_API_PATH_PREFIXES) ||
    SERVICE_API_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

function isAuthApiPath(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function isDocsApiPath(pathname: string): boolean {
  return DOCS_API_PATHS.has(pathname);
}

function isUnsafeMethod(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

function hasAnyPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname.startsWith(prefix));
}

function hasBearerToken(request: NextRequest): boolean {
  return (request.headers.get("authorization") ?? "").startsWith("Bearer ");
}

function isSameOriginBrowserMutation(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const expectedOrigins = getExpectedOrigins(request);

  if (origin) return expectedOrigins.has(origin);
  if (referer) {
    try {
      return expectedOrigins.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return false;
}

function firstForwardedHeaderValue(value: string | null): string | null {
  return value?.split(",")[0]?.trim() || null;
}

function getExpectedOrigins(request: NextRequest): Set<string> {
  const origins = new Set<string>([request.nextUrl.origin]);

  // Explicitly configured app URLs are also trusted, for deployments where
  // the app is reached through a public URL that differs from the request
  // host (e.g. behind a CDN or reverse proxy).
  for (const raw of [process.env.SPCTRE_APP_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // ignore malformed config
    }
  }

  const forwardedHost = firstForwardedHeaderValue(request.headers.get("x-forwarded-host"));
  const host = forwardedHost ?? request.headers.get("host");
  if (!host) return origins;

  const forwardedProto = firstForwardedHeaderValue(request.headers.get("x-forwarded-proto"));
  const protocol = forwardedProto ?? request.nextUrl.protocol.replace(/:$/, "");
  origins.add(`${protocol}://${host}`);
  return origins;
}

function parseAllowedSourceIps(): Set<string> {
  return new Set(
    (process.env.SPCTRE_ALLOWED_SOURCE_IPS ?? "")
      .split(",")
      .map((ip) => ip.trim())
      .filter(Boolean),
  );
}

/**
 * How many proxies in front of this service append to `x-forwarded-for`.
 *
 * `x-forwarded-for` is client-supplied until a proxy we control overwrites or
 * appends to it, so only the entries a known proxy added can be trusted. With
 * N declared hops the client address is the Nth entry from the right; anything
 * to the left of it was supplied by the caller and may be forged.
 *
 * Unset (the default) keeps the historical leftmost-entry behaviour, which is
 * spoofable. Deployments that gate on the source-IP allowlist should declare
 * the real hop count — see the warning in `deriveClientIp`.
 */
function trustedProxyHops(): number | null {
  const raw = process.env.SPCTRE_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return null;
  const hops = Number.parseInt(raw, 10);
  return Number.isFinite(hops) && hops > 0 ? hops : null;
}

// Stands in for a client address that cannot be attributed. Never an address,
// so it can never appear in SPCTRE_ALLOWED_SOURCE_IPS and pass the allowlist.
const UNATTRIBUTABLE_CLIENT_IP = "unattributable";

let warnedAboutUntrustedClientIp = false;

function deriveClientIp(request: NextRequest, allowlistInUse: boolean): string {
  const forwarded = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const hops = trustedProxyHops();

  if (hops !== null) {
    // Fewer entries than declared hops means the request did not traverse the
    // proxy chain we declared, so nothing it carries is attributable. Falling
    // back to another request header here would hand the answer straight back
    // to the caller: someone reaching the service directly could send no
    // x-forwarded-for and an x-real-ip of any allowlisted address. x-real-ip is
    // only trustworthy when the outermost proxy sets it, and a proxy trusted
    // that far has already appended the x-forwarded-for entry we want.
    //
    // The placeholder is deliberately not an address: it matches no allowlist,
    // and it collapses all unattributable traffic into one rate-limit bucket
    // rather than handing out a fresh bucket per forged value.
    return forwarded[forwarded.length - hops] ?? UNATTRIBUTABLE_CLIENT_IP;
  }

  if (allowlistInUse && !warnedAboutUntrustedClientIp) {
    warnedAboutUntrustedClientIp = true;
    console.warn(
      "[proxy] SPCTRE_ALLOWED_SOURCE_IPS is set but SPCTRE_TRUSTED_PROXY_HOPS is not. " +
        "The source-IP allowlist is being evaluated against a client-supplied " +
        "x-forwarded-for value and can be bypassed. Set SPCTRE_TRUSTED_PROXY_HOPS to the " +
        "number of proxies in front of this service.",
    );
  }

  // Legacy path: the leftmost entry, then x-real-ip. Both are caller-supplied.
  return forwarded[0] || request.headers.get("x-real-ip") || "127.0.0.1";
}

function isHealthPath(pathname: string): boolean {
  return HEALTH_PATHS.has(pathname);
}

// The machine API answers to a credential, not to a network location. Agents,
// SDK clients, and our own MCP server reach it from addresses that are not, and
// cannot be, operator addresses — a Cloud Run service egresses from whatever
// Google hands it. Holding these behind the operator allowlist made the control
// plane unreachable to the clients it exists to serve.
function isMachineApiPath(pathname: string): boolean {
  return (
    MACHINE_API_PATHS.has(pathname) ||
    hasAnyPrefix(pathname, MACHINE_API_PATH_PREFIXES) ||
    MACHINE_API_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

// A payment provider's fleet and our own checkout surface both reach this
// service from addresses that are not, and will never be, an operator address.
// The source-IP allowlist is not what protects these endpoints: each verifies
// its own credential — a signature or a shared secret — before doing any work.
function isSelfAuthenticatingRequest(request: NextRequest): boolean {
  if (request.method !== "POST") return false;
  const { pathname } = request.nextUrl;
  return (
    SELF_AUTHENTICATING_PATHS.has(pathname) ||
    SELF_AUTHENTICATING_PATH_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function buildCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV !== "production";
  const devConnectSources = isDev ? " ws: wss:" : "";
  return [
    "default-src 'self'",
    // www.gstatic.com + www.google.com — reCAPTCHA scripts loaded by Firebase RecaptchaVerifier
    `script-src 'self' 'nonce-${nonce}' https://www.gstatic.com https://www.google.com${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https://cdn.simpleicons.org https://logo.clearbit.com",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    // reCAPTCHA v2/v3 renders an iframe hosted on google.com
    "frame-src https://www.google.com https://recaptcha.google.com",
    // Firebase Auth + reCAPTCHA v2/v3/Enterprise API calls made from the browser
    `connect-src 'self'${devConnectSources} https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://recaptchaenterprise.googleapis.com https://www.google.com`,
  ].join("; ");
}

function applySecurityHeaders(response: NextResponse, csp?: string): NextResponse {
  if (csp) response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (process.env.NODE_ENV === "production") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains; preload",
    );
  }
  return response;
}

function passThrough(request: NextRequest, nonce: string): NextResponse {
  const csp = buildCsp(nonce);
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Next.js derives script nonces from the request-side CSP header; the response
  // header is what the browser enforces. Both must carry the same value.
  requestHeaders.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  return applySecurityHeaders(response, csp);
}

import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

function getPositiveIntegerEnv(name: string, defaultValue: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

const rateLimitMaxRequests = getPositiveIntegerEnv("SPCTRE_RATE_LIMIT_MAX_REQUESTS", 100);
const rateLimitWindowSeconds = getPositiveIntegerEnv("SPCTRE_RATE_LIMIT_WINDOW_SECONDS", 60);
const rateLimitWindowMs = rateLimitWindowSeconds * 1000;

// Fallback in-memory rate limiter for OSS / no-Redis environments.
// Per-instance only: on multi-instance deployments the effective global limit
// is N x the configured limit and resets on every scale event. Global rate
// limiting requires the Upstash binding (UPSTASH_REDIS_REST_URL/TOKEN).
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
function checkMemoryRateLimit(
  ip: string,
  limit: number,
  windowMs: number,
): { success: boolean; reset: number } {
  if (rateLimitMap.size > 10000) {
    const now = Date.now();
    for (const [key, value] of rateLimitMap.entries()) {
      if (now > value.resetAt) {
        rateLimitMap.delete(key);
      }
    }
  }

  const now = Date.now();
  const record = rateLimitMap.get(ip);
  if (!record || now > record.resetAt) {
    const resetAt = now + windowMs;
    rateLimitMap.set(ip, { count: 1, resetAt });
    return { success: true, reset: resetAt };
  }
  if (record.count >= limit) {
    return { success: false, reset: record.resetAt };
  }
  record.count += 1;
  return { success: true, reset: record.resetAt };
}

function rateLimitedResponse(reset: number): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
  return NextResponse.json(
    { error: "Too many requests." },
    { status: 429, headers: { "Retry-After": retryAfter.toString() } },
  );
}

const upstashUrl = process.env.UPSTASH_REDIS_REST_URL;
const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;

let upstashRatelimit: Ratelimit | null = null;
if (upstashUrl && upstashToken) {
  upstashRatelimit = new Ratelimit({
    redis: new Redis({ url: upstashUrl, token: upstashToken }),
    limiter: Ratelimit.slidingWindow(rateLimitMaxRequests, `${rateLimitWindowSeconds} s`),
    analytics: false,
  });
}

export async function proxy(request: NextRequest) {
  const nonce = generateNonce();

  if (!process.env.DATABASE_URL) {
    return passThrough(request, nonce);
  }

  const { pathname } = request.nextUrl;
  const allowedSourceIps = parseAllowedSourceIps();
  const ip = deriveClientIp(request, allowedSourceIps.size > 0);

  if (
    allowedSourceIps.size > 0 &&
    !isHealthPath(pathname) &&
    !isMachineApiPath(pathname) &&
    !isSelfAuthenticatingRequest(request) &&
    !allowedSourceIps.has(ip)
  ) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }

  if (
    isUnsafeMethod(request.method) &&
    !hasBearerToken(request) &&
    Boolean(request.cookies.get(SESSION_COOKIE)?.value) &&
    !isSameOriginBrowserMutation(request)
  ) {
    return NextResponse.json({ error: "Invalid request origin." }, { status: 403 });
  }

  // Apply rate limiting to API and Auth routes
  if (isApiPath(pathname) || isAuthApiPath(pathname) || isServiceApiPath(pathname)) {
    if (upstashRatelimit) {
      const { success, reset } = await upstashRatelimit.limit(ip);
      if (!success) {
        return rateLimitedResponse(reset);
      }
    } else {
      const { success, reset } = checkMemoryRateLimit(ip, rateLimitMaxRequests, rateLimitWindowMs);
      if (!success) {
        return rateLimitedResponse(reset);
      }
    }
  }

  // docs.spctre.dev — rewrite root-relative paths to /help-docs/* and bypass session auth.
  //
  // The host is taken from a request header, so this branch is reachable by
  // anyone who sets one. It therefore excuses only the docs site's own surface:
  // the search endpoint Orama calls, and paths that rewrite under /help-docs.
  // Every other API path falls through to the session gate below, and this runs
  // after rate limiting so docs traffic is limited like anything else.
  //
  // The docs pages render their links with the app-host paths (the Fumadocs
  // source's `/help-docs` baseUrl, and the `/api-docs` nav link), so a path
  // that already names a docs page is left alone and served by the branches
  // below exactly as on the app host. Prefixing it again would send every
  // in-page link to `/help-docs/help-docs/...` and 404.
  if (isDocsHost(request)) {
    if (isDocsApiPath(pathname)) {
      return passThrough(request, nonce);
    }
    if (!isApiPath(pathname) && !isDocsPagePath(pathname)) {
      const url = request.nextUrl.clone();
      url.pathname = pathname === "/" ? "/help-docs" : "/help-docs" + pathname;
      const csp = buildCsp(nonce);
      const requestHeaders = new Headers(request.headers);
      requestHeaders.set("x-nonce", nonce);
      requestHeaders.set("content-security-policy", csp);
      requestHeaders.set("x-is-docs", "true");
      const response = NextResponse.rewrite(url, { request: { headers: requestHeaders } });
      return applySecurityHeaders(response, csp);
    }
  }

  if (pathname === "/api-docs") {
    return NextResponse.next();
  }

  if (pathname === "/help-docs" || pathname.startsWith("/help-docs/")) {
    const csp = buildCsp(nonce);
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("content-security-policy", csp);
    requestHeaders.set("x-is-docs", "true");
    const response = NextResponse.next({ request: { headers: requestHeaders } });
    return applySecurityHeaders(response, csp);
  }

  if (isPublicPath(pathname) || isServiceApiPath(pathname) || isAuthApiPath(pathname)) {
    return passThrough(request, nonce);
  }

  const sessionId = request.cookies.get(SESSION_COOKIE)?.value;
  const sessionGuard = request.cookies.get(SESSION_GUARD_COOKIE)?.value;
  if (sessionId && sessionGuard) {
    const guardClaims = await verifySessionGuardToken(sessionGuard, sessionId);
    if (guardClaims) {
      if (!guardClaims.mfa) {
        if (isApiPath(pathname)) {
          return NextResponse.json({ error: "MFA verification required." }, { status: 403 });
        }

        const loginUrl = new URL("/login", request.url);
        loginUrl.searchParams.set("mfa", "required");
        loginUrl.searchParams.set("next", pathname);
        return NextResponse.redirect(loginUrl);
      }
      return passThrough(request, nonce);
    }
  }

  if (!sessionId && !sessionGuard) {
    if (isApiPath(pathname)) {
      return NextResponse.json({ error: "Authentication required." }, { status: 401 });
    }

    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  const response = isApiPath(pathname)
    ? NextResponse.json({ error: "Invalid or expired session." }, { status: 401 })
    : (() => {
        const loginUrl = new URL("/login", request.url);
        loginUrl.searchParams.set("next", pathname);
        return NextResponse.redirect(loginUrl);
      })();
  response.cookies.delete(SESSION_COOKIE);
  response.cookies.delete(SESSION_GUARD_COOKIE);

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|_next/webpack-hmr|favicon.ico|icon.svg).*)"],
};
