/**
 * The DKP Guide's wording. Each block has built-in text; Guild Leaders and
 * Guild Admins can change it on the page. A change is kept in the guild's
 * settings table (key dkp_guide.<block>); blocks without one follow the
 * built-in text. The value and payout tables are not text: they always come
 * from the live settings.
 */
import { eq, inArray } from "drizzle-orm";
import { settings as settingsTable, type Tx } from "@tn/db";
import type { GuildSettings } from "@tn/config";
import { recordAudit, type Actor } from "./audit";
import type { Access } from "./access";
import { dkpVisible } from "./dkp";
import { PermissionError, UserError } from "./errors";
import { AUTO_CLOSE_HOURS } from "./events";

export interface GuideText {
  title: string;
  text: string;
}

/**
 * Built-in wording. Synopsis and "what you can spend" depend on the spending
 * setting, so each way of spending has its own block and its own edits.
 */
export const GUIDE_BLOCKS = {
  "synopsis-pooled": {
    title: "Read this first",
    text: "{guild} uses an open bid, pooled DKP system where your DKP is earned and spent by you, not your individual characters.",
  },
  "synopsis-character": {
    title: "Read this first",
    text: "{guild} uses an open bid DKP system where each of your characters earns and spends its own DKP.",
  },
  overview: {
    title: "Overview",
    text: "DKP are points you earn by showing up for the guild and spend on the items you win. The bot takes attendance and does the math, and every point earned or spent is kept on record.",
  },
  "how-it-works": {
    title: "How it works",
    text: `1. **Sign up.** Find an event on the [Schedule](/schedule) tab, click Going in its Discord channel, and pick the character you're bringing.
2. **Be in voice.** The bot records who is in the event's voice channel at the start, every hour, and at each kill.
3. **Check your attendance.** If a check missed you, add yourself with My attendance.
4. **Get paid.** The event is archived {archiveDays} after it starts. That's when its awards and item costs reach your balance. Until then they are pending.
5. **Spend it.** When you win an item with a bid, the bid comes out of your DKP.`,
  },
  "your-balance": {
    title: "Your balance",
    text: "Your balance is everything you've earned minus everything you've spent. See yours, with every award and purchase and what is still pending, on [My characters](/characters). Everyone's is on the [Roster](/roster), and `/who` shows it in Discord.",
  },
  earning: { title: "Earning DKP", text: "" },
  "event-payouts": {
    title: "Event payouts",
    text: "An event can pay at several points, and you earn each one you're there for. How much depends on the event type and the raid mob: see [DKP values](#values).",
  },
  attendance: {
    title: "Attendance",
    text: `- Attendance comes from the voice channel, not from your signup. Clicking Going doesn't earn DKP on its own.
- Missed a check you were there for? Click **My attendance** on the event's panel in Discord and tick it, or tick it on the event's page here. You can do this until the event is archived.
- DKP goes to the character you signed up with. For non-RSVP, immediate events (e.g. batphone events), your highest-level character is used.`,
  },
  bonuses: {
    title: "Bonuses and adjustments",
    text: "Officers can put a bonus on one attendance check or on all of them: either a multiplier (×1.5) or a flat amount (+5). They can also adjust anyone's DKP by hand, up or down. These all show in your history.",
  },
  tracking: {
    title: "Hourly roles",
    text: `Some jobs pay by the hour, like tracking a raid mob's spawn window. Officers set these roles up and switch them on when they're needed; the ones in use are listed below. Sign in with a role's **Start** button on the [Schedule](/schedule) tab or \`/role start\`, and follow the instructions it shows you.

- You can hold one role at a time.
- A role ends when you stop it (**Stop** or \`/role stop\`), at its time limit, when officers switch it off, or when a raid starts for the mob it's tied to. A spawn window role also ends when the mob pops or its time of death is recorded. The bot sends you a DM when it does.
- Pay is by the minute, rounded down for each session. At 6 DKP per hour, every full 10 minutes pays 1.
- It goes to your highest-level character and reaches your balance right away.`,
  },
  spending: { title: "Spending DKP", text: "" },
  bidding: {
    title: "Bidding on an item",
    text: `- Overbidding is not allowed. It is your responsibility to know your current DKP and never bid more than that amount minus any pending purchases. Members can face consequences for this at officer discretion.
- Bids must be for at least 1 DKP.
- There are no need rolls at DKP events. An item nobody bids on is looted by an officer or their proxy to disenchant.
- **The high bidder closes the bid.** If that's you, make each of these four calls in guild chat:

| When | Call |
| --- | --- |
| 1 minute left | \`/Guild [item link] to [winner name] closing in 1 minute\` |
| 30 seconds left | \`/Guild [item link] to [winner name] closing in 30 seconds\` |
| 10 seconds left | \`/Guild [item link] to [winner name] closing in 10 seconds\` |
| Last call | \`/Guild [item link] to [winner name] LAST CALL\` |`,
  },
  "winning-items": {
    title: "After you win",
    text: `1. **Add the item to the event yourself.** The high bidder does this, with \`/event item add\` in the event's thread in Discord (the **Add Item** button on the event's panel shows how), or on the event's page on the site. Name the item and your character, and put your winning bid in DKP (\`cost\` in the command). That is what the item costs you.
2. Check the bot's reply shows the right cost. If it's wrong, delete the item and add it again. An officer can also fix it for you.

Recording your win is your responsibility. So the record stays right, any guild member or applicant can also add an item, with its cost, for whoever won it.
3. The cost comes out of your balance when the event is archived, together with what you earned there.

Items lock when the event closes, {closeHours} after it starts, so add yours during the raid. If one was recorded by mistake, deleting it from the event refunds its cost. After the lock, only an officer can add or delete an item, until the event is archived.`,
  },
  "spend-pooled": {
    title: "What you can spend",
    text: `Your DKP is **pooled**. Each award is recorded on the character who earned it, but any of your characters can spend from the total across all of them.

Pending DKP isn't in your balance yet, and neither are pending costs. If you won something at a recent event, allow for it before you bid again.`,
  },
  "spend-character": {
    title: "What you can spend",
    text: `DKP is kept **per character**. Each of your characters spends only what it earned itself, so sign up with the one you want to gear.

Pending DKP isn't in your balance yet, and neither are pending costs. If you won something at a recent event, allow for it before you bid again.`,
  },
  // Shown only while DKP Decay is on (Settings > DKP).
  decay: {
    title: "DKP Decay",
    text: "DKP decay takes a small percent off balances on a regular schedule. It keeps DKP moving, so that points earned long ago count for less over time than points from recent raids.",
  },
  "decay-how": {
    title: "How decay works",
    text: `- Decay runs once per period: at the start of every Monday if it's weekly, or on the 1st of every month if it's monthly.
- Each time, your balance loses the decay rate, rounded to the nearest whole DKP. For example, at 10% a balance of 400 loses 40.
- Pending DKP doesn't decay, because it isn't in your balance yet.
- Each decay shows as its own line in your history on [My characters](/characters).`,
  },
  "decay-protection": {
    title: "Time protection",
    text: `- Recently earned DKP can be protected. Anything you earned within the protected time is left alone, and only your older DKP decays.
- For example, you have 400 DKP and earned 150 of it within the protected time. At 10%, decay applies to the other 250, so you lose 25.
- Spending uses your oldest DKP first, so what you have left is always your most recently earned.`,
  },
  "decay-floor": {
    title: "Decay floor",
    text: `- The floor is the balance where decay stops. If you're at or below it, you lose nothing.
- Decay never takes you below the floor. For example, with a floor of 100 and a balance of 105, you lose at most 5.
- The floor looks at your whole balance, including protected DKP.`,
  },
  values: {
    title: "DKP values",
    text: "These are the current values, straight from what officers have set. An event locks in its values when it starts, so later changes don't affect it.",
  },
} satisfies Record<string, GuideText>;

export type GuideBlockId = keyof typeof GUIDE_BLOCKS;
export const GUIDE_BLOCK_IDS = Object.keys(GUIDE_BLOCKS) as GuideBlockId[];

export const GUIDE_TITLE_MAX = 80;
export const GUIDE_TEXT_MAX = 6000;

const PREFIX = "dkp_guide.";
type GuildLike = { name: string; settings: GuildSettings };

export interface GuideBlock extends GuideText {
  id: GuideBlockId;
  /** Changed from the built-in text. */
  edited: boolean;
}

/** Guild Leaders and Guild Admins change the guide's wording. */
export function canEditDkpGuide(guild: Pick<GuildLike, "settings">, access: Access | null | undefined) {
  return dkpVisible(guild, access) && !!access?.canManageSystem;
}

/** Every block as this guild has it, placeholders still in place. */
export async function dkpGuideText(db: Tx): Promise<Record<GuideBlockId, GuideBlock>> {
  const rows = await db.select({ key: settingsTable.key, value: settingsTable.value }).from(settingsTable).where(inArray(settingsTable.key, GUIDE_BLOCK_IDS.map((id) => PREFIX + id)));
  const own = new Map(rows.map((r) => [r.key, r.value as GuideText]));
  return Object.fromEntries(
    GUIDE_BLOCK_IDS.map((id) => {
      const mine = own.get(PREFIX + id);
      return [id, { id, ...(mine ? { title: mine.title, text: mine.text } : GUIDE_BLOCKS[id]), edited: !!mine }];
    }),
  ) as Record<GuideBlockId, GuideBlock>;
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** What each {placeholder} stands for right now, so the text keeps up with Settings. */
export function guidePlaceholders(guild: GuildLike): Record<string, string> {
  return {
    guild: guild.name,
    archiveDays: plural(guild.settings.events.archiveDays, "day"),
    closeHours: plural(AUTO_CLOSE_HOURS, "hour"),
  };
}

/** Puts the current values in. Unknown {words} stay as typed. */
export function fillGuideText(text: string, values: Record<string, string>) {
  return text.replace(/\{(\w+)\}/g, (all, k: string) => (Object.hasOwn(values, k) ? values[k]! : all));
}

/**
 * Saves a block's wording, or (null) puts the built-in text back. `base` is
 * what the editor started from: if someone else changed the block since, the
 * save is refused instead of overwriting their words.
 */
export async function saveGuideBlock(db: Tx, actor: Actor, guild: GuildLike, blockId: string, next: GuideText | null, base?: GuideText) {
  if (!canEditDkpGuide(guild, actor.access)) throw new PermissionError("Only Guild Leaders and Guild Admins can edit the guide.");
  if (!Object.hasOwn(GUIDE_BLOCKS, blockId)) throw new UserError("That part of the guide no longer exists.");
  const id = blockId as GuideBlockId;
  const builtIn = GUIDE_BLOCKS[id];
  const clean = (t: GuideText): GuideText => ({ title: t.title.replace(/\s+/g, " ").trim(), text: t.text.replace(/\r\n?/g, "\n").trim() });
  const same = (a: GuideText, b: GuideText) => a.title === b.title && a.text === b.text;
  const wanted = next ? clean(next) : builtIn;
  if (!wanted.title) throw new UserError("The heading can't be empty.");
  if (wanted.title.length > GUIDE_TITLE_MAX) throw new UserError(`The heading can be at most ${GUIDE_TITLE_MAX} characters.`);
  if (wanted.text.length > GUIDE_TEXT_MAX) throw new UserError(`The text can be at most ${GUIDE_TEXT_MAX} characters.`);
  const key = PREFIX + id;
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(settingsTable).where(eq(settingsTable.key, key)).for("update");
    const before: GuideText = row ? (row.value as GuideText) : builtIn;
    if (base && !same(clean(base), clean(before))) throw new UserError("Someone else changed this part while you were editing. Copy your text, press Cancel, and edit it again.");
    if (same(before, wanted)) return { changed: false };
    if (same(wanted, builtIn)) await tx.delete(settingsTable).where(eq(settingsTable.key, key));
    else {
      await tx
        .insert(settingsTable)
        .values({ key, value: wanted, updatedBy: actor.discordId })
        .onConflictDoUpdate({ target: [settingsTable.guildId, settingsTable.key], set: { value: wanted, updatedBy: actor.discordId, updatedAt: new Date() } });
    }
    await recordAudit(tx, actor, {
      type: "dkp",
      action: next ? "dkp_guide.edited" : "dkp_guide.reset",
      summary: next ? `${actor.name} edited "${wanted.title}" in the DKP Guide` : `${actor.name} put back the original "${wanted.title}" in the DKP Guide`,
      entityType: "dkp_guide",
      entityId: id,
      before,
      after: wanted,
    });
    return { changed: true };
  });
}
