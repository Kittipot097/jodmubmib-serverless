import type { AuthConfig } from "./config";

/** As long as the refresh token lives (packages/infra/src/auth.ts). */
const REFRESH_MAX_AGE = 30 * 24 * 60 * 60;
const ATTEMPT_MAX_AGE = 10 * 60;

/**
 * Tokens stay in cookies page scripts cannot read. `Lax` keeps them off cross-site POSTs but lets
 * them through on the redirect back from Cognito. On HTTPS the `__Host-` prefix makes the browser
 * insist on Secure, this exact host and path "/"; plain HTTP is only for localhost.
 */
export function sessionCookies(config: AuthConfig) {
  const secure = config.appOrigin.startsWith("https://");
  const prefix = secure ? "__Host-" : "";
  const options = { httpOnly: true, sameSite: "lax", secure, path: "/" } as const;
  const names = { access: `${prefix}jm_access`, refresh: `${prefix}jm_refresh`, attempt: `${prefix}jm_attempt` };
  return {
    names,
    access: (value: string, maxAge: number) => ({ name: names.access, value, maxAge, ...options }),
    refresh: (value: string) => ({ name: names.refresh, value, maxAge: REFRESH_MAX_AGE, ...options }),
    attempt: (value: string) => ({ name: names.attempt, value, maxAge: ATTEMPT_MAX_AGE, ...options }),
    /** Deleting needs the same attributes: browsers ignore a `__Host-` cookie without Secure. */
    expired: (name: string) => ({ name, value: "", maxAge: 0, ...options }),
  };
}
