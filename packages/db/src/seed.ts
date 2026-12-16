import { databaseUrl } from "@tn/config";
import { createDb, withGuild } from "./index";
import { listServedGuilds } from "./guild";
import { seedCatalog } from "./seed-data";

const { db, client } = createDb(databaseUrl(), 1);
for (const g of await listServedGuilds(db)) {
  const result = await withGuild(g.id, (tx) => seedCatalog(tx), db);
  console.log(`${g.name}: seeded ${result.classes} classes, ${result.races} races, ${result.skills} skills (new rows only).`);
}
await client.end();
