import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth/config";
import { sessionCookies } from "@/lib/auth/cookies";
import { refreshTokens, userIdFrom } from "@/lib/auth/oauth";

/** Refresh this long before the access token expires, so it outlives the request it is used in. */
const LEEWAY_SECONDS = 60;

/**
 * Keeps a session alive: swaps the refresh token for a new access token when the old one has
 * expired. It has to happen here because Server Components cannot set cookies.
 *
 * It does not decide who may see a page. Pages and actions call `requireUser`, and AppSync checks
 * the token again.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const config = authConfig();
  if (!config) return NextResponse.next();

  const jar = sessionCookies(config);
  const accessToken = request.cookies.get(jar.names.access)?.value;
  if (accessToken && userIdFrom(accessToken, config, Date.now(), LEEWAY_SECONDS)) return NextResponse.next();
  const refreshToken = request.cookies.get(jar.names.refresh)?.value;
  if (!refreshToken) return NextResponse.next();

  const refreshed = await refreshTokens(config, refreshToken);
  if (!refreshed.ok) {
    if (refreshed.error.kind === "unavailable") {
      // Keep the cookies: the session may still be good when Cognito answers again.
      console.error(`refreshing the session failed: ${refreshed.error.detail}`);
      return NextResponse.next();
    }
    request.cookies.delete([jar.names.access, jar.names.refresh]);
    const response = NextResponse.next({ request: { headers: request.headers } });
    response.cookies.set(jar.expired(jar.names.access));
    response.cookies.set(jar.expired(jar.names.refresh));
    return response;
  }

  // Both ways: the page being rendered now reads the request, the browser keeps the response.
  const access = jar.access(refreshed.value.accessToken, refreshed.value.expiresInSeconds);
  request.cookies.set(access.name, access.value);
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.cookies.set(access);
  return response;
}

export const config = {
  // Everything but build assets and the sign-in routes, which manage the cookies themselves.
  matcher: ["/((?!_next/|auth/|favicon.ico).*)"],
};
