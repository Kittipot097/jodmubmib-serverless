import { createHash, randomBytes } from "node:crypto";
import { err, ok, type Result } from "@jodmubmib/domain";
import { z } from "zod";
import type { AuthConfig } from "./config";

/** One sign-in in progress, kept in a short-lived cookie between leaving for Cognito and coming back. */
export type SignInAttempt = { state: string; verifier: string; next: string };

export const SignInAttemptSchema = z.object({ state: z.string().min(1), verifier: z.string().min(1), next: z.string() });

export function newAttempt(next: string): SignInAttempt {
  return { state: randomBytes(32).toString("base64url"), verifier: randomBytes(32).toString("base64url"), next };
}

/**
 * Where to go after signing in. The value comes from a URL anyone can craft, so only a path in
 * this app is accepted; anything else ("//evil.example", "/\evil.example") becomes the home page.
 */
export function safeNext(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  const base = "http://app.invalid";
  if (!URL.canParse(value, base)) return "/";
  const url = new URL(value, base);
  if (url.origin !== base || url.pathname.startsWith("//") || /^\/(auth|sign-in)(\/|$)/.test(url.pathname)) return "/";
  return url.pathname + url.search;
}

const callbackUrl = (config: AuthConfig) => `${config.appOrigin}/auth/callback`;

export function authorizeUrl(config: AuthConfig, attempt: SignInAttempt): string {
  const url = new URL("/oauth2/authorize", config.signInUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: callbackUrl(config),
    scope: "openid",
    state: attempt.state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
  }).toString();
  return url.toString();
}

/** Ends the session at Cognito too, so the next sign-in asks for the password again. */
export function signOutUrl(config: AuthConfig): string {
  const url = new URL("/logout", config.signInUrl);
  url.search = new URLSearchParams({ client_id: config.clientId, logout_uri: `${config.appOrigin}/sign-in` }).toString();
  return url.toString();
}

export type Tokens = { accessToken: string; expiresInSeconds: number };
export type NewSession = Tokens & { refreshToken: string };

/** `rejected`: the code or refresh token is no good. `unavailable`: Cognito could not answer. */
export type TokenError = { kind: "rejected" } | { kind: "unavailable"; detail: string };

const TokenResponse = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(1).optional(),
});

/** Below the ~10 s Amplify allows the proxy, which calls this on the way to a page. */
const TIMEOUT_MS = 5_000;

async function post(config: AuthConfig, path: string, form: Record<string, string>): Promise<Response> {
  return fetch(new URL(path, config.signInUrl), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: config.clientId, ...form }).toString(),
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function requestTokens(config: AuthConfig, form: Record<string, string>): Promise<Result<z.infer<typeof TokenResponse>, TokenError>> {
  try {
    const res = await post(config, "/oauth2/token", form);
    // 400 is OAuth's answer to a bad grant; other failures say nothing about the token.
    if (res.status === 400) return err({ kind: "rejected" });
    if (!res.ok) return err({ kind: "unavailable", detail: `HTTP ${res.status}` });
    return ok(TokenResponse.parse(await res.json()));
  } catch (error) {
    return err({ kind: "unavailable", detail: error instanceof Error ? error.name : "unknown" });
  }
}

export async function exchangeCode(config: AuthConfig, code: string, verifier: string): Promise<Result<NewSession, TokenError>> {
  const res = await requestTokens(config, {
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl(config),
    code_verifier: verifier,
  });
  if (!res.ok) return res;
  const { access_token, expires_in, refresh_token } = res.value;
  if (!refresh_token) return err({ kind: "unavailable", detail: "no refresh token" });
  return ok({ accessToken: access_token, expiresInSeconds: expires_in, refreshToken: refresh_token });
}

export async function refreshTokens(config: AuthConfig, refreshToken: string): Promise<Result<Tokens, TokenError>> {
  const res = await requestTokens(config, { grant_type: "refresh_token", refresh_token: refreshToken });
  if (!res.ok) return res;
  return ok({ accessToken: res.value.access_token, expiresInSeconds: res.value.expires_in });
}

/** Makes the refresh token useless. Best effort: signing out must work when Cognito is down. */
export async function revoke(config: AuthConfig, refreshToken: string): Promise<void> {
  try {
    const res = await post(config, "/oauth2/revoke", { token: refreshToken });
    if (!res.ok) console.error(`revoking the refresh token failed: HTTP ${res.status}`);
  } catch (error) {
    console.error("revoking the refresh token failed", error instanceof Error ? error.name : error);
  }
}

const AccessTokenClaims = z.object({
  sub: z.string().min(1),
  iss: z.string(),
  client_id: z.string(),
  token_use: z.literal("access"),
  exp: z.number(),
});

/**
 * The user id in an access token of this app, or null if the token is malformed, expired or from
 * another user pool or client.
 *
 * This does not check the signature and is not what protects the data: AppSync verifies the
 * token on every request and takes the user id from it. A forged cookie gets a page with no data.
 */
export function userIdFrom(accessToken: string, config: AuthConfig, nowMs: number, leewaySeconds = 0): string | null {
  try {
    const payload = accessToken.split(".")[1] ?? "";
    const claims = AccessTokenClaims.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    if (claims.iss !== config.issuer || claims.client_id !== config.clientId) return null;
    return claims.exp * 1000 > nowMs + leewaySeconds * 1000 ? claims.sub : null;
  } catch {
    return null;
  }
}
