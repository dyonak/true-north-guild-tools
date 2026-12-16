import { loadConfig } from "@tn/config";
import { closeDb, platformDb } from "@tn/db";
import { startAuditFeed } from "./audit-feed";
import { log } from "./log";
import { BotService } from "./service";

const config = loadConfig();
const db = platformDb();
const service = new BotService(db, config);

async function shutdown(signal: string) {
  log.info(`${signal} received, shutting down`);
  await service.stop();
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await service.start();
startAuditFeed(db, () => service.activeGuilds());
