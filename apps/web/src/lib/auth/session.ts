import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authConfig } from "./config";
import { sessionCookies } from "./cookies";
import { userIdFrom } from "./oauth";

/** Who the request acts as. `accessToken` is null only on sample data. */
export type User = { id: string; accessToken: string | null };

/** The owner of the sample receipts, when the app runs without a backend. */
export const DEMO_USER: User = { id: "user_demo", accessToken: null };

export async function currentUser(): Promise<User | null> {
  const config = authConfig();
  if (!config) return DEMO_USER;
  const accessToken = (await cookies()).get(sessionCookies(config).names.access)?.value;
  if (!accessToken) return null;
  const id = userIdFrom(accessToken, config, Date.now());
  return id === null ? null : { id, accessToken };
}

/** The signed-in user, or a redirect to the sign-in page. Every page and action starts here. */
export async function requireUser(next = "/"): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(next === "/" ? "/sign-in" : `/sign-in?${new URLSearchParams({ next })}`);
  return user;
}
