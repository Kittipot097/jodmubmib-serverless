import "server-only";
import type { GraphqlTransport } from "./appsync-store";

/**
 * Sends GraphQL requests to AppSync as the signed-in user. AppSync verifies the access token and
 * takes the user id from it, so this server needs no AWS credentials and cannot act for anyone
 * who has not signed in (ADR 0008).
 */
export function createUserTransport(url: string, accessToken: string): GraphqlTransport {
  return async (query, variables) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: accessToken },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`AppSync responded ${res.status} ${res.statusText}`);
    return (await res.json()) as Awaited<ReturnType<GraphqlTransport>>;
  };
}
