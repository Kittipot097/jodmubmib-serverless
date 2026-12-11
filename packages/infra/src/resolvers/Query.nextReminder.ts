// Access pattern 7: the reminder with the highest due mileage. Reminder keys sort by due
// mileage (docs/data-model.md), so it is the last item of the user's REMINDER# range.
import { util, type Context } from "@aws-appsync/utils";
import * as ddb from "@aws-appsync/utils/dynamodb";
import { REMINDER_PREFIX, userPk, type TableKey } from "@jodmubmib/domain/table";
import { toGqlReminder, type ReminderItem } from "./mapping";

type Args = { userId: string };

export function request(ctx: Context<Args>) {
  return ddb.query<TableKey>({
    query: { PK: { eq: userPk(ctx.args.userId) }, SK: { beginsWith: REMINDER_PREFIX } },
    scanIndexForward: false,
    limit: 1,
  });
}

export function response(ctx: Context<Args, object, object, object, { items: ReminderItem[] }>) {
  if (ctx.error) util.error(ctx.error.message, ctx.error.type);
  const item = ctx.result.items[0];
  return item ? toGqlReminder(item) : null;
}
