import { seedDemoData, stackOutputs } from "./aws";

const { TableName } = await stackOutputs();
const count = await seedDemoData(TableName);
console.log(`Seeded ${count} demo documents into ${TableName}`);
