// Access pattern 2: one receipt of a user. The key includes the user id, so a document id
// belonging to someone else simply is not found.
import { util, type Context } from "@aws-appsync/utils";
import * as ddb from "@aws-appsync/utils/dynamodb";
import { documentSk, userPk, type TableKey } from "@jodmubmib/domain/table";
import { callerId } from "./caller";
import { toGqlDocument, type DocumentItem } from "./mapping";

type Args = { id: string };

export function request(ctx: Context<Args>) {
  return ddb.get<TableKey>({ key: { PK: userPk(callerId(ctx)), SK: documentSk(ctx.args.id) } });
}

export function response(ctx: Context<Args, object, object, object, DocumentItem | null>) {
  if (ctx.error) util.error(ctx.error.message, ctx.error.type);
  if (ctx.result === null || ctx.result === undefined) return null;
  return toGqlDocument(ctx.result);
}
