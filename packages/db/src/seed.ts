import { databaseUrl } from "@tn/config";
import { createDb } from "./index";
import { seedCatalog } from "./seed-data";

const { db, client } = createDb(databaseUrl(), 1);
const result = await seedCatalog(db);
console.log(`Seeded ${result.classes} classes, ${result.races} races, ${result.skills} skills (new rows only).`);
await client.end();
