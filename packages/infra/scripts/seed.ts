// Give one signed-in user the sample receipts. It replaces that user's data, so it asks for the id:
//   pnpm --filter @jodmubmib/infra seed <user id, the Cognito "sub">
import { seedSampleData, stackOutputs } from "./aws";

const userId = process.argv[2];
if (!userId) throw new Error("usage: seed <user id>");
const { TableName } = await stackOutputs();
const count = await seedSampleData(TableName, userId);
console.log(`Seeded ${count} sample documents for ${userId}`);
