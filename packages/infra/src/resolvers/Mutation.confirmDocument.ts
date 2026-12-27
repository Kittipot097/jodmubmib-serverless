// Access pattern 3: confirm a reviewed receipt. The condition makes the state transition atomic:
// if two requests confirm the same receipt, exactly one succeeds.
import { util, type Context } from "@aws-appsync/utils";
import * as ddb from "@aws-appsync/utils/dynamodb";
import { documentSk, userPk } from "@jodmubmib/domain/table";
import { callerId } from "./caller";
import { confirmInputProblem, fromConfirmInput, toGqlDocument, type ConfirmReceiptInput, type DocumentItem } from "./mapping";

type Args = { id: string; data: ConfirmReceiptInput };

export function request(ctx: Context<Args>) {
  const problem = confirmInputProblem(ctx.args.data);
  if (problem !== null) util.error(problem, "ValidationError");

  return ddb.update({
    key: { PK: userPk(callerId(ctx)), SK: documentSk(ctx.args.id) },
    update: {
      status: "confirmed",
      // `replace` writes the whole map. A plain object here becomes per-field paths
      // (SET data.mileage = ...), which fails because a needs_review item has no `data` yet.
      data: ddb.operations.replace(fromConfirmInput(ctx.args.data)),
      // Server time, not client time.
      confirmedAt: util.time.nowISO8601(),
      extracted: ddb.operations.remove(),
    },
    // Fails for a missing item too, because a missing attribute never equals a value.
    condition: { status: { eq: "needs_review" } },
  });
}

export function response(ctx: Context<Args, object, object, object, DocumentItem>) {
  if (ctx.error) {
    if (ctx.error.type === "DynamoDB:ConditionalCheckFailedException") {
      util.error("Receipt does not exist or is not waiting for review", "InvalidTransition");
    }
    util.error(ctx.error.message, ctx.error.type);
  }
  return toGqlDocument(ctx.result);
}
