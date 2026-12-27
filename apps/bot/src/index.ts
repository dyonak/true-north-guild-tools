import { loadConfig } from "@tn/config";
import { closeDb, platformDb } from "@tn/db";
import { startAuditFeed } from "./audit-feed";
import { log } from "./log";
import { BotService } from "./service";
import { startShareFeed } from "./shares";

const config = loadConfig();
const db = platformDb();
const service = new BotService(db, config);

let auditFeed: { stop(): Promise<void> } | undefined;
let shareFeed: { stop(): Promise<void> } | undefined;
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${signal} received, finishing work in progress and shutting down`);
  await Promise.all([service.stop(), auditFeed?.stop(), shareFeed?.stop()]);
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await service.start();
auditFeed = startAuditFeed(db, () => service.activeGuilds());
shareFeed = startShareFeed(db, () => service.activeGuilds());
