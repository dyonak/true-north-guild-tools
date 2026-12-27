/**
 * Discord's channel permission arithmetic, for the web app: which channels a
 * member (or the bot) can post in, worked out from the server's roles and each
 * channel's overwrites as Discord's REST API returns them. The bot itself asks
 * discord.js instead; this is for offering only channels that will work.
 */

export const DISCORD_PERMS = {
  administrator: 1n << 3n,
  viewChannel: 1n << 10n,
  sendMessages: 1n << 11n,
  embedLinks: 1n << 14n,
} as const;

export interface PermRole {
  id: string;
  /** The role's permission bits, as Discord sends them (a decimal string). */
  permissions: string;
}

export interface PermOverwrite {
  id: string;
  /** 0 = a role, 1 = a member. */
  type: number;
  allow: string;
  deny: string;
}

export interface PermMember {
  id: string;
  roles: string[];
  /** When a timeout ends, if they're timed out. */
  communicationDisabledUntil?: string | null;
}

export interface PermServer {
  /** The server's id, which is also the id of its @everyone role. */
  id: string;
  ownerId?: string | null;
  roles: readonly PermRole[];
}

const bits = (s: string | undefined | null) => {
  try {
    return BigInt(s ?? "0");
  } catch {
    return 0n;
  }
};
const ALL = ~0n;

/** A member's permission bits in one channel, following Discord's documented order of overwrites. */
export function channelPermissions(server: PermServer, member: PermMember, overwrites: readonly PermOverwrite[] = []): bigint {
  if (server.ownerId && server.ownerId === member.id) return ALL;
  const roleBits = new Map(server.roles.map((r) => [r.id, bits(r.permissions)]));
  let perms = roleBits.get(server.id) ?? 0n;
  for (const id of member.roles) perms |= roleBits.get(id) ?? 0n;
  if (perms & DISCORD_PERMS.administrator) return ALL;

  const everyone = overwrites.find((o) => o.id === server.id);
  if (everyone) perms = (perms & ~bits(everyone.deny)) | bits(everyone.allow);
  let allow = 0n;
  let deny = 0n;
  for (const o of overwrites) {
    if (o.type !== 0 || o.id === server.id || !member.roles.includes(o.id)) continue;
    allow |= bits(o.allow);
    deny |= bits(o.deny);
  }
  perms = (perms & ~deny) | allow;
  const own = overwrites.find((o) => o.type === 1 && o.id === member.id);
  if (own) perms = (perms & ~bits(own.deny)) | bits(own.allow);
  return perms;
}

/** Whether the member can post a message in the channel (and, with `embeds`, one with an embed). */
export function canPostIn(server: PermServer, member: PermMember, overwrites: readonly PermOverwrite[] = [], { embeds = false, now = new Date() } = {}): boolean {
  const perms = channelPermissions(server, member, overwrites);
  const admin = perms === ALL;
  // A timed-out member can't send anywhere (owners and administrators can't be timed out).
  if (!admin && member.communicationDisabledUntil && new Date(member.communicationDisabledUntil) > now) return false;
  const need = DISCORD_PERMS.viewChannel | DISCORD_PERMS.sendMessages | (embeds ? DISCORD_PERMS.embedLinks : 0n);
  return (perms & need) === need;
}
