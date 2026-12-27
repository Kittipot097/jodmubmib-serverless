import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/auth/callback/route";
import { GET as signIn } from "@/app/auth/sign-in/route";
import { proxy } from "@/proxy";
import { authConfig, type AuthConfig } from "./config";
import { sessionCookies } from "./cookies";
import { safeNext, signOutUrl, userIdFrom } from "./oauth";

const env = {
  APPSYNC_URL: "https://api.example/graphql",
  COGNITO_SIGN_IN_URL: "https://pool.auth.ap-southeast-1.amazoncognito.com",
  COGNITO_CLIENT_ID: "client1",
  COGNITO_USER_POOL_ID: "ap-southeast-1_Pool1",
  APP_ORIGIN: "https://app.example",
};
const config = authConfig(env) as AuthConfig;
const NOW = Date.parse("2026-12-27T10:00:00.000Z");

const token = (claims: Record<string, unknown> = {}) => {
  const payload = { sub: "user-1", iss: config.issuer, client_id: "client1", token_use: "access", exp: NOW / 1000 + 3600, ...claims };
  return `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
};

const request = (path: string, cookies: Record<string, string> = {}) =>
  // The host the server sees behind Amplify's proxy is not the app's address.
  new NextRequest(`http://localhost:3000${path}`, {
    headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ") },
  });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<typeof fetch>();
const sentForm = () => new URLSearchParams(String(fetchMock.mock.calls[0]?.[1]?.body));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe("authConfig", () => {
  it("is off on sample data and derives the issuer from the pool id otherwise", () => {
    expect(authConfig({})).toBeNull();
    expect(config.issuer).toBe("https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Pool1");
  });

  it.each(["COGNITO_SIGN_IN_URL", "COGNITO_CLIENT_ID", "COGNITO_USER_POOL_ID", "APP_ORIGIN"])(
    "refuses to run on the real backend without %s",
    (name) => {
      expect(() => authConfig({ ...env, [name]: undefined })).toThrow(name);
    },
  );
});

describe("safeNext", () => {
  it("keeps a path in this app, with its query", () => {
    expect(safeNext("/documents/abc?x=1")).toBe("/documents/abc?x=1");
  });

  it.each([null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/\t/evil.example", "/.//evil.example", "javascript:alert(1)", "/auth/sign-in", "/sign-in"])(
    "sends %j home",
    (value) => {
      expect(safeNext(value)).toBe("/");
    },
  );
});

describe("userIdFrom", () => {
  it("reads the user id of a current token", () => {
    expect(userIdFrom(token(), config, NOW)).toBe("user-1");
  });

  it.each([
    ["expired", token({ exp: NOW / 1000 })],
    ["from another user pool", token({ iss: "https://cognito-idp.ap-southeast-1.amazonaws.com/ap-southeast-1_Other" })],
    ["for another client", token({ client_id: "client2" })],
    ["an ID token", token({ token_use: "id" })],
    ["not a token", "garbage"],
  ])("rejects a token that is %s", (_case, value) => {
    expect(userIdFrom(value, config, NOW)).toBeNull();
  });
});

describe("cookies", () => {
  it("are unreadable to scripts and bound to the host on HTTPS", () => {
    const cookie = sessionCookies(config).refresh("r");
    expect(cookie).toMatchObject({ name: "__Host-jm_refresh", httpOnly: true, secure: true, sameSite: "lax", path: "/" });
  });

  it("work on http://localhost, where the prefix is not possible", () => {
    expect(sessionCookies({ ...config, appOrigin: "http://localhost:3000" }).refresh("r")).toMatchObject({ name: "jm_refresh", secure: false, httpOnly: true });
  });
});

describe("signing in", () => {
  it("goes to Cognito with PKCE and a state, and remembers both", async () => {
    const res = await signIn(request("/auth/sign-in?next=/documents/d1"));
    const url = new URL(res.headers.get("location") ?? "");
    const attempt = JSON.parse(res.cookies.get("__Host-jm_attempt")?.value ?? "") as { state: string; verifier: string; next: string };

    expect(url.origin + url.pathname).toBe("https://pool.auth.ap-southeast-1.amazoncognito.com/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "client1",
      redirect_uri: "https://app.example/auth/callback",
      scope: "openid",
      state: attempt.state,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    });
    expect(attempt.next).toBe("/documents/d1");
    expect(url.toString()).not.toContain(attempt.verifier);
  });

  const attempt = { "__Host-jm_attempt": JSON.stringify({ state: "s1", verifier: "v1", next: "/documents/d1" }) };

  it("swaps the code for tokens, stores them and returns to the page asked for", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { access_token: token(), refresh_token: "r1", id_token: "i", expires_in: 3600, token_type: "Bearer" }));
    const res = await callback(request("/auth/callback?code=c1&state=s1", attempt));

    expect(Object.fromEntries(sentForm())).toEqual({
      client_id: "client1",
      grant_type: "authorization_code",
      code: "c1",
      redirect_uri: "https://app.example/auth/callback",
      code_verifier: "v1",
    });
    expect(res.headers.get("location")).toBe("https://app.example/documents/d1");
    expect(res.cookies.get("__Host-jm_access")).toMatchObject({ value: token(), httpOnly: true, maxAge: 3600 });
    expect(res.cookies.get("__Host-jm_refresh")).toMatchObject({ value: "r1", httpOnly: true });
    expect(res.cookies.get("__Host-jm_attempt")).toMatchObject({ value: "", maxAge: 0 });
  });

  it.each([
    ["another state (a sign-in pushed on this browser)", "/auth/callback?code=c1&state=other", attempt],
    ["no attempt in this browser", "/auth/callback?code=c1&state=s1", {}],
    ["no code (the user cancelled)", "/auth/callback?error=access_denied&state=s1", attempt],
  ])("refuses a callback with %s without calling Cognito", async (_case, path, cookies) => {
    const res = await callback(request(path, cookies));
    expect(res.headers.get("location")).toBe("https://app.example/sign-in?error=failed");
    expect(res.cookies.get("__Host-jm_access")).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tells a refused code from an unreachable Cognito", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { error: "invalid_grant" }));
    expect((await callback(request("/auth/callback?code=c1&state=s1", attempt))).headers.get("location")).toContain("error=failed");
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    expect((await callback(request("/auth/callback?code=c1&state=s1", attempt))).headers.get("location")).toContain("error=unavailable");
  });
});

describe("proxy", () => {
  const expired = { "__Host-jm_access": token({ exp: NOW / 1000 - 1 }), "__Host-jm_refresh": "r1" };
  /** The cookies the page being rendered will see. */
  const forwarded = (res: Response) => res.headers.get("x-middleware-request-cookie") ?? "";

  it("leaves a current session, a visitor without one, and sample data alone", async () => {
    await proxy(request("/", { "__Host-jm_access": token(), "__Host-jm_refresh": "r1" }));
    await proxy(request("/"));
    vi.stubEnv("APPSYNC_URL", "");
    await proxy(request("/", expired));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["expired", NOW / 1000 - 1],
    ["about to expire", NOW / 1000 + 30],
  ])("refreshes a token that is %s, for this request and for the browser", async (_case, exp) => {
    const fresh = token({ sub: "user-1", exp: NOW / 1000 + 3600 });
    fetchMock.mockResolvedValueOnce(json(200, { access_token: fresh, expires_in: 3600 }));
    const res = await proxy(request("/", { ...expired, "__Host-jm_access": token({ exp }) }));

    expect(Object.fromEntries(sentForm())).toEqual({ client_id: "client1", grant_type: "refresh_token", refresh_token: "r1" });
    expect(res.cookies.get("__Host-jm_access")?.value).toBe(fresh);
    expect(forwarded(res)).toContain(fresh);
  });

  it("ends the session when the refresh token is no longer good", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { error: "invalid_grant" }));
    const res = await proxy(request("/", expired));
    expect(res.cookies.get("__Host-jm_refresh")).toMatchObject({ value: "", maxAge: 0, secure: true });
    expect(forwarded(res)).not.toContain("r1");
  });

  it("keeps the session when Cognito is only unreachable", async () => {
    fetchMock.mockResolvedValueOnce(json(503, {}));
    const res = await proxy(request("/", expired));
    expect(res.headers.getSetCookie()).toEqual([]);
  });
});

it("signs out at Cognito and comes back to the sign-in page", () => {
  const url = new URL(signOutUrl(config));
  expect(url.pathname).toBe("/logout");
  expect(url.searchParams.get("logout_uri")).toBe("https://app.example/sign-in");
});
