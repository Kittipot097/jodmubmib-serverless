import { z } from "zod";

/** What the web app needs to know about the Cognito user pool (stack outputs, ADR 0008). */
export type AuthConfig = {
  /** The hosted sign-in pages, e.g. https://jodmubmib-1a2b3c4d.auth.ap-southeast-1.amazoncognito.com */
  signInUrl: string;
  clientId: string;
  issuer: string;
  /** Where this app is served. Taken from configuration: behind a proxy the request's host is not it. */
  appOrigin: string;
};

const origin = z.url({ protocol: /^https?$/ }).refine((v) => new URL(v).origin === v, "must be an origin without a path or trailing slash");

const Env = z.object({
  COGNITO_SIGN_IN_URL: origin,
  COGNITO_CLIENT_ID: z.string().min(1),
  COGNITO_USER_POOL_ID: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d_[A-Za-z0-9]+$/, "must look like ap-southeast-1_AbCdEfGhI"),
  APP_ORIGIN: origin,
});

/**
 * Null when the app runs on sample data (no APPSYNC_URL), where there is nobody to sign in.
 * With the real backend a missing setting is an error, never a fallback to an open app.
 */
export function authConfig(env: Record<string, string | undefined> = process.env): AuthConfig | null {
  if (!env.APPSYNC_URL) return null;
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`APPSYNC_URL is set, so sign-in must be configured: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  }
  const { COGNITO_SIGN_IN_URL, COGNITO_CLIENT_ID, COGNITO_USER_POOL_ID, APP_ORIGIN } = parsed.data;
  const region = COGNITO_USER_POOL_ID.split("_")[0];
  return {
    signInUrl: COGNITO_SIGN_IN_URL,
    clientId: COGNITO_CLIENT_ID,
    issuer: `https://cognito-idp.${region}.amazonaws.com/${COGNITO_USER_POOL_ID}`,
    appOrigin: APP_ORIGIN,
  };
}
