import "server-only";
import { Sha256 } from "@aws-crypto/sha256-js";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { SignatureV4 } from "@smithy/signature-v4";
import type { GraphqlTransport } from "./appsync-store";

/**
 * Sends GraphQL requests to AppSync signed with SigV4. Credentials come from the default
 * provider chain: `aws login` locally, an IAM role when hosted. The API accepts IAM-signed
 * requests only (ADR 0003).
 */
export function createSignedTransport({ url, region }: { url: string; region: string }): GraphqlTransport {
  const endpoint = new URL(url);
  const signer = new SignatureV4({ credentials: fromNodeProviderChain(), region, service: "appsync", sha256: Sha256 });

  return async (query, variables) => {
    const body = JSON.stringify({ query, variables });
    const signed = await signer.sign({
      method: "POST",
      protocol: endpoint.protocol,
      hostname: endpoint.hostname,
      path: endpoint.pathname,
      headers: { host: endpoint.hostname, "content-type": "application/json" },
      body,
    });
    const res = await fetch(endpoint, { method: "POST", headers: signed.headers, body, cache: "no-store" });
    if (!res.ok) throw new Error(`AppSync responded ${res.status} ${res.statusText}`);
    return (await res.json()) as Awaited<ReturnType<GraphqlTransport>>;
  };
}
