// Stands in for Cognito's hosted pages and AppSync, so the sign-in flow can be tested in a real
// browser without an AWS account. It enforces what the real services do for this app: PKCE, one
// use per code, and data chosen by the token. Two users exist; only alice has a receipt.
import { Buffer } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import process from "node:process";
import { URL, URLSearchParams } from "node:url";

const [, , port, appOrigin] = process.argv;
const POOL = "ap-southeast-1_Stub";
const CLIENT = "stub-client";
const codes = new Map(); // code → { user, challenge }
const refreshTokens = new Map(); // refresh token → user

const accessToken = (user) => {
  const claims = {
    sub: user,
    iss: `https://cognito-idp.ap-southeast-1.amazonaws.com/${POOL}`,
    client_id: CLIENT,
    token_use: "access",
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
};

const receipt = {
  __typename: "ConfirmedDocument",
  id: "01KB4T1Q2W0000000000000001",
  imageKey: "k",
  uploadedAt: "2026-12-20T09:00:00.000Z",
  confirmedAt: "2026-12-20T09:01:00.000Z",
  data: { serviceDate: "2026-12-20", garageName: "Garage of alice", mileage: 1000, totalAmount: 100, items: [] },
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  let body = "";
  for await (const chunk of req) body += chunk;
  const send = (status, type, text, headers = {}) => res.writeHead(status, { "content-type": type, ...headers }).end(text);
  const json = (status, value) => send(status, "application/json", JSON.stringify(value));
  const q = url.searchParams;
  const form = new URLSearchParams(body);

  switch (url.pathname) {
    case "/health":
      return send(200, "text/plain", "ok");
    case "/oauth2/authorize": {
      if (q.get("client_id") !== CLIENT || q.get("redirect_uri") !== `${appOrigin}/auth/callback` || q.get("code_challenge_method") !== "S256") {
        return send(400, "text/plain", "bad request");
      }
      const links = ["alice", "bob"].map((user) => {
        const code = randomUUID();
        codes.set(code, { user, challenge: q.get("code_challenge") });
        return `<a href="${q.get("redirect_uri")}?${new URLSearchParams({ code, state: q.get("state") })}">${user}</a>`;
      });
      return send(200, "text/html", `<h1>Stub sign-in</h1>${links.join(" ")}`);
    }
    case "/oauth2/token": {
      if (form.get("grant_type") === "refresh_token") {
        const user = refreshTokens.get(form.get("refresh_token"));
        return user ? json(200, { access_token: accessToken(user), expires_in: 3600 }) : json(400, { error: "invalid_grant" });
      }
      const grant = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!grant || grant.challenge !== challenge) return json(400, { error: "invalid_grant" });
      const refresh = randomUUID();
      refreshTokens.set(refresh, grant.user);
      return json(200, { access_token: accessToken(grant.user), refresh_token: refresh, expires_in: 3600 });
    }
    case "/oauth2/revoke":
      refreshTokens.delete(form.get("token"));
      return send(200, "text/plain", "");
    case "/logout":
      if (q.get("logout_uri") !== `${appOrigin}/sign-in`) return send(400, "text/plain", "bad request");
      return send(302, "text/plain", "", { location: q.get("logout_uri") });
    case "/graphql": {
      const payload = (req.headers.authorization ?? "").split(".")[1];
      if (!payload) return json(401, { errors: [{ errorType: "UnauthorizedException", message: "no" }] });
      const user = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).sub;
      const { query, variables } = JSON.parse(body);
      if (query.includes("userId")) return json(200, { errors: [{ message: "unknown argument userId" }] });
      const docs = user === "alice" ? [receipt] : [];
      if (query.includes("ListDocuments")) return json(200, { data: { documents: { items: docs, nextToken: null } } });
      if (query.includes("GetDocument")) return json(200, { data: { document: docs.find((d) => d.id === variables.id) ?? null } });
      return json(200, { data: { nextReminder: null } });
    }
    default:
      return send(404, "text/plain", "not found");
  }
}).listen(Number(port));
