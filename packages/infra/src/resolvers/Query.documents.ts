// Access pattern 1: a user's receipts, newest first.
import { util, type Context } from "@aws-appsync/utils";
import * as ddb from "@aws-appsync/utils/dynamodb";
import { DOC_PREFIX, userPk, type TableKey } from "@jodmubmib/domain/table";
import { callerId } from "./caller";
import { pageSize, toGqlDocument, type DocumentItem } from "./mapping";

type Args = { limit?: number | null; nextToken?: string | null };
type QueryResult = { items: DocumentItem[]; nextToken?: string | null };

export function request(ctx: Context<Args>) {
  return ddb.query<TableKey>({
    query: { PK: { eq: userPk(callerId(ctx)) }, SK: { beginsWith: DOC_PREFIX } },
    scanIndexForward: false,
    limit: pageSize(ctx.args.limit),
    nextToken: ctx.args.nextToken ?? null,
  });
}

export function response(ctx: Context<Args, object, object, object, QueryResult>) {
  if (ctx.error) util.error(ctx.error.message, ctx.error.type);
  return {
    items: ctx.result.items.map((item) => toGqlDocument(item)),
    nextToken: ctx.result.nextToken ?? null,
  };
}
