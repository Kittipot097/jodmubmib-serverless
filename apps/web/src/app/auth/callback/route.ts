import { redirect } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import { authConfig, type AuthConfig } from "@/lib/auth/config";
import { sessionCookies } from "@/lib/auth/cookies";
import { exchangeCode, safeNext, SignInAttemptSchema, type SignInAttempt } from "@/lib/auth/oauth";

function parseAttempt(value: string | undefined): SignInAttempt | null {
  try {
    return SignInAttemptSchema.parse(JSON.parse(value ?? ""));
  } catch {
    return null;
  }
}

/** Every way out ends the attempt, so a code or state can be used once only. */
function leave(config: AuthConfig, path: string): NextResponse {
  const { names, expired } = sessionCookies(config);
  const response = NextResponse.redirect(new URL(path, config.appOrigin), 303);
  response.cookies.set(expired(names.attempt));
  return response;
}

/** Back from Cognito: swap the one-time code for tokens and store them in cookies. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const config = authConfig();
  if (!config) redirect("/");
  const jar = sessionCookies(config);
  const attempt = parseAttempt(request.cookies.get(jar.names.attempt)?.value);
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");

  // Without the attempt's own state this could be someone else's sign-in, pushed on this browser.
  if (!attempt || !code || state !== attempt.state) return leave(config, "/sign-in?error=failed");

  const session = await exchangeCode(config, code, attempt.verifier);
  if (!session.ok) {
    console.error("sign-in failed", session.error);
    return leave(config, `/sign-in?error=${session.error.kind === "rejected" ? "failed" : "unavailable"}`);
  }
  const response = leave(config, safeNext(attempt.next));
  response.cookies.set(jar.access(session.value.accessToken, session.value.expiresInSeconds));
  response.cookies.set(jar.refresh(session.value.refreshToken));
  return response;
}
