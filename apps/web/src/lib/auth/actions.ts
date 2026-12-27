"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authConfig } from "./config";
import { sessionCookies } from "./cookies";
import { revoke, signOutUrl } from "./oauth";

/** Sign out here and at Cognito. An access token already issued stays valid for up to an hour. */
export async function signOut(): Promise<void> {
  const config = authConfig();
  if (!config) redirect("/");
  const jar = await cookies();
  const { names, expired } = sessionCookies(config);
  const refreshToken = jar.get(names.refresh)?.value;
  jar.set(expired(names.access));
  jar.set(expired(names.refresh));
  if (refreshToken) await revoke(config, refreshToken);
  redirect(signOutUrl(config));
}
