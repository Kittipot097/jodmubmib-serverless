// Who is calling. The id comes from the token AppSync has already verified, never from an
// argument, so a caller cannot ask for another user's data (ADR 0008).
import { util, type AppSyncIdentityCognito, type Context } from "@aws-appsync/utils";

export function callerId(ctx: Context): string {
  const identity = ctx.identity as AppSyncIdentityCognito | null | undefined;
  if (!identity || !identity.sub) util.unauthorized();
  return (identity as AppSyncIdentityCognito).sub;
}
