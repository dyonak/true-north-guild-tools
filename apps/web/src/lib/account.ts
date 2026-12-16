import "server-only";
import { cache } from "react";
import { loadConfig } from "@tn/config";
import { auth } from "@/auth";
import { getSite } from "./site";

export interface Account {
  discordId: string;
  name: string;
  image: string | null;
  isSuperAdmin: boolean;
}

/** The person logged in on the DKPHall site itself. */
export const getAccount = cache(async (): Promise<Account | null> => {
  if ((await getSite()).kind !== "platform") return null;
  const session = await auth();
  if (!session?.discordId || !session.platform) return null;
  return {
    discordId: session.discordId,
    name: session.user?.name ?? "Unknown",
    image: session.user?.image ?? null,
    isSuperAdmin: loadConfig().platform.superAdmins.includes(session.discordId),
  };
});
