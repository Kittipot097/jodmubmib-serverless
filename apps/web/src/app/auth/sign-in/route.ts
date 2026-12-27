import { redirect } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth/config";
import { sessionCookies } from "@/lib/auth/cookies";
import { authorizeUrl, newAttempt, safeNext } from "@/lib/auth/oauth";

/** Start signing in: remember this attempt in a cookie and go to Cognito's page. */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const config = authConfig();
  if (!config) redirect("/");
  const attempt = newAttempt(safeNext(request.nextUrl.searchParams.get("next")));
  const response = NextResponse.redirect(authorizeUrl(config, attempt), 303);
  response.cookies.set(sessionCookies(config).attempt(JSON.stringify(attempt)));
  return response;
}
