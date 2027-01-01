/**
 * The command guide, shared by the website's Discord guide and the bot's
 * /polarishelp. Keep it in sync with apps/bot/src/commands.
 */
export type GuideCategoryId = "general" | "timers" | "character" | "event";

export interface GuideCommand {
  /** What a member types, or the button's name for entries that aren't commands. */
  command: string;
  what: string;
  example: string;
  note?: string;
  /** Buttons and how-it-works entries: shown in details, left out of the short command list. */
  notCommand?: boolean;
  /** Only shown to people who have the events feature. */
  events?: boolean;
  /** Only shown to people who have the points feature. */
  dkp?: boolean;
  /** Only shown to people who have the mob timers feature. */
  timers?: boolean;
  /** Extra sentence for people who have the points feature (kept out of view until it's announced). */
  dkpNote?: string;
}

export interface GuideCategory {
  id: GuideCategoryId;
  title: string;
  commands: GuideCommand[];
}

export const COMMAND_GUIDE: GuideCategory[] = [
  {
    id: "general",
    title: "General",
    commands: [
      {
        command: "/who",
        what: "Look up a guild member by Discord name or by any of their character names. Only you see the answer unless you add public:True. Works in a DM with the bot too.",
        example: "/who name:Thorin",
        dkpNote: "With DKP on for everyone, it also shows their DKP total, 30-day attendance, and their 5 most recent events and items.",
      },
      {
        command: "/dkp adjust",
        what: "Add or take away DKP from a character, with a reason. Officers and up. The change shows in the member's history and the audit log.",
        example: "/dkp adjust name:Thorin amount:-10 justification:Left raid early",
        note: "A member's name works too: it goes to their highest-level character.",
        dkp: true,
      },
      {
        command: "/item search",
        what: "Show an item's slot, flags, stats, who can use it and which mobs drop it (with their zones). The card includes the item's game chat link to copy. Only you see the answer unless you add public:True. Works in any channel or in a DM with the bot.",
        example: "/item search item:Robe of Shifting Sand",
        events: true,
      },
      {
        command: "/batphone · /bp",
        what: "Send any message to the batphone channel with an @everyone ping, signed with your name. /bp is the short name for the same command.",
        example: "/bp message:Train to Wyrm Lair in 10, bring fire resist",
        events: true,
      },
      {
        command: "/jokerphone · /jp",
        what: "The batphone for non-raid content: send any message to the jokerphone channel with an @everyone ping, signed with your name. /jp is the short name for the same command.",
        example: "/jp message:Group forming for Night Harbor, need a healer and a tank",
        note: "It only sends the message. It doesn't open an event.",
        events: true,
      },
      {
        command: "/polarishelp",
        what: "List the bot's commands. Pick a category to see what each command does, with an example.",
        example: "/polarishelp category:Event",
      },
    ],
  },
  {
    id: "timers",
    title: "Timers & Tracking",
    commands: [
      {
        command: "/pop",
        what: "A mob just spawned. With batphone:True it sends an @everyone batphone and opens a Single Raid Event with its own channel; with batphone:False it only marks the mob as up.",
        example: "/pop mob:Lord Ga'Duuz batphone:True",
        events: true,
      },
      {
        command: "/tod",
        what: "Record a mob's time of death, now or some time ago (hours_ago and minutes_ago add up, up to 14 days). Only mobs with a respawn time (set in Taxonomy) are listed. For mobs with a respawn variance it's also saved on the mob's running raid event.",
        example: "/tod mob:Lord Ga'Duuz minutes_ago:5",
        note: "For mobs with a variance, if nobody records one, the first item added with /event item add sets it, or else the time the event closed (marked as rough).",
        events: true,
      },
      {
        command: "/earthquake",
        what: "Members and above: an earthquake just respawned the world mobs without resetting their timers. Run it right away. Gives every world mob an earthquake spawn and sends an EARTHQUAKE! batphone signed with your name. Raid them with /pop and /tod as usual: the first /tod on each mob uses its earthquake spawn up and leaves the real timer alone, and more reports of the same kill change nothing.",
        example: "/earthquake",
        timers: true,
        note: "A mob that was already called up keeps its normal spawn. Spawns nobody calls up lapse after 24 hours. On the Schedule tab officers can end the earthquake early and switch a kill between earthquake and normal, for example a kill reported before /earthquake was run. A second /earthquake, or a second /pop batphone for the same mob, within 30 seconds is ignored.",
        events: true,
      },
      {
        command: "/role start",
        what: "Sign in to an hourly role: Tracking a mob's spawn window, or another role officers have switched on. The mob box is only needed for some roles. For Tracking it lists the mobs you can track right now (window open, or no time of death known). You hold one role at a time.",
        example: "/role start role:Tracking mob:Lord Ga'Duuz",
        note: "Tracking stops on its own when the mob pops, when a time of death is recorded, or at the role's time limit. Any role tied to a mob ends when that mob's raid starts, and every role ends if officers switch it off. The bot DMs you whenever yours ends.",
        dkpNote: "Each session earns the role's DKP per hour (or the mob's own rate), rounded down.",
        timers: true,
      },
      {
        command: "/role stop",
        what: "Sign out of your hourly role. Officers can pick someone who's in a role to sign them out.",
        example: "/role stop",
        timers: true,
      },
      {
        command: "/role enable · /role disable",
        what: "Officers: switch an hourly role on or off on the fly. Switching one off signs out everyone in it, paid for the time they served.",
        example: "/role disable role:Tracking",
        timers: true,
        dkp: true,
      },
    ],
  },
  {
    id: "character",
    title: "Character",
    commands: [
      {
        command: "/character add",
        what: "Add a character by its first name, or its first and last name if it has a surname. Class, race, and level are optional.",
        example: "/character add name:Thorin class:Fighter race:Dwarf level:12",
        note: "Officers can add player:@someone to add a character for another member.",
      },
      {
        command: "/character edit",
        what: "Change a character's name, class, race, or level. Only the fields you fill in change.",
        example: "/character edit character:Thorin level:15",
        note: "To add a surname, rename the character: /character edit character:Thorin name:Thorin Oakenshield (or use Rename on My characters). Officers can add player:@someone to move the character to another member.",
      },
      {
        command: "/character remove",
        what: "Remove one of your characters from the roster.",
        example: "/character remove character:Thorin",
      },
      {
        command: "/character list",
        what: "List characters with their keys and skills. Shows yours unless you pick a player.",
        example: "/character list player:@Kaela",
      },
      {
        command: "/character skill set",
        what: "Set a tradeskill value on a character. Setting it again overwrites the old value.",
        example: "/character skill set character:Thorin skill:Carpentry value:186",
      },
      {
        command: "/character skill remove",
        what: "Remove a skill from a character.",
        example: "/character skill remove character:Thorin skill:Carpentry",
      },
      {
        command: "/character key add",
        what: "Mark that a character holds a key.",
        example: "/character key add character:Thorin key:Crypt Key",
      },
      {
        command: "/character key remove",
        what: "Remove a key from a character.",
        example: "/character key remove character:Thorin key:Crypt Key",
      },
      {
        command: "/character key list",
        what: "List the guild's keys, linked to their wiki pages where a link is set. Raid keys are marked with crossed swords.",
        example: "/character key list",
        note: "Officers add and edit the key list on the website under Admin > Taxonomy.",
      },
    ],
  },
  {
    id: "event",
    title: "Event",
    commands: [
      {
        command: "/event list",
        what: "Shows running events, events starting in the next 24 hours, and mobs that are up or will be in their spawn window in that time. Only you see it.",
        example: "/event list",
        note: "Spawn windows come from a mob's last time of death (/tod) and its respawn ± variance in Taxonomy.",
        events: true,
      },
      {
        command: "/event type",
        what: "Changes the event's type, for example a Single Raid Event from a batphone that turned into an hourly raid. Use it in the event's discussion thread. Officers, the event's creator, or whoever sent the batphone.",
        example: "/event type type:Hourly Raid",
        events: true,
      },
      {
        command: "/event item add",
        what: "Record an item that dropped and the character who won it. Use it in the event's discussion thread (or channel) while the event is active; it doesn't work anywhere else. Anyone from applicant up can add items, here or on the event's page on the site.",
        example: "/event item add item:Robe of Shifting Sand character:Thorin",
        note: "Paste a wiki link instead of a name to add a new item to the item list. Items lock when the event closes; after that only officers can add or delete them, until the event is archived. The event channel itself is closed to messages, so type these in the event's thread. The Add Item and Delete Item buttons on the event's panel show how and link the thread.",
        dkpNote: "Add cost: with the winning bid to charge it to the winner (spent from their own points or their member's pool, as Settings says). Recording it is the winner's job, but anyone from applicant up can add an item and its cost for any winner, to keep the record right. Once DKP is open to everyone, every item needs a cost of at least 1.",
        events: true,
      },
      {
        command: "/event end",
        what: "Stop a running event's hourly attendance checks for good, in its thread or channel. If the last check was over 30 minutes ago, one final attendance is taken right then (not on a Single Raid Event). Items and attendance fixes stay open until it closes. Officers, the event's creator, or whoever sent the batphone.",
        example: "/event end",
        events: true,
      },
      {
        command: "Pause Event / Resume Raid / Stop Hourly Raid",
        what: "Buttons on the panel of a running event, for the same people as /event end. Pausing stops the hourly clock; resuming picks it up at the same minute. Stop is the same as /event end.",
        example: "Pause 21 minutes in; Hour 1 is taken 39 minutes after you resume",
        notCommand: true,
        events: true,
      },
      {
        command: "/event kill",
        what: "Record a kill at the event; the bot notes who is in voice at that moment. An event can have several kills, of its own mob or any raid mob. Officers and the event's creator, in the event's thread or channel while it's active.",
        example: "/event kill mob:Thrallmaster Zladen",
        note: "Same as the Add Kill button in the event's channel. /tod and items never record a kill. It works only where a kill pays DKP: the event's type and mob need a Kill value. Missed the voice check? Use My attendance. On a single award raid (what a batphone opens) it marks the whole raid Kill, like its Kill button: everyone on its attendance gets the one Kill award. Any applicant or member can mark a single award raid.",
        events: true,
      },
      {
        command: "/event nokill",
        what: "Record a failed attempt at the event; the bot notes who is in voice at that moment, and they get the No Kill value. An event can have several. Officers only, in the event's thread or channel while it's active.",
        example: "/event nokill",
        note: "Same as the Add No-Kill button in the event's channel. To take one back, an officer deletes its checkpoint on the event page. On a single award raid it marks the whole raid No Kill, like its No Kill button; press Kill to switch it. Any applicant or member can mark a single award raid.",
        events: true,
      },
      {
        command: "/event bonus multiplier / flat",
        what: "Put a one-time bonus on one attendance check, or on all checks (later ones too): multiply what it pays, or add a flat amount at each check. A justification is required. Officers and up, in the event's thread or channel until it's archived. The result is posted for everyone, with a Remove Bonus button for officers.",
        example: "/event bonus multiplier check:Hour 2 value:1.5 justification:Double DKP weekend",
        note: "Bonuses don't stack: setting one again replaces it, and a check's own bonus wins over All checks. A single award raid has one award, so only All checks applies to it.",
        events: true,
        dkp: true,
      },
      {
        command: "/event bonus remove",
        what: "Remove a bonus from a check or from All checks. The list shows only what has one. Officers and up.",
        example: "/event bonus remove check:Hour 2",
        events: true,
        dkp: true,
      },
      {
        command: "/event item delete",
        what: "Delete an item recorded by mistake, while the event is still active. The list shows each item with who won it, so two of the same drop can be told apart. Officers and the event's creator can delete any item; everyone else can delete the ones they added.",
        example: "/event item delete item:Robe of Shifting Sand → Thorin",
        note: "If the event has no items yet, the list says so and nothing is deleted.",
        events: true,
      },
      {
        command: "Going / Tentative / Can't make it",
        what: "Buttons on the pinned panel in each event channel, until the event starts. Pick a character in the private menu that opens; its class decides your role.",
        example: "Click Going, then pick Thorin",
        note: "Only Going takes a spot. If a role or the event is full you join the waitlist and get pinged when a spot opens. Clicking Interested on the Discord event does not sign you up.",
        notCommand: true,
        events: true,
      },
      {
        command: "My attendance",
        what: "Fix your own attendance if you missed a voice checkpoint (On time, every hour, and each kill). A single award raid has one attendance list: the button just asks whether you were at the raid.",
        example: "Click My attendance, tick On time and Hour 1",
        notCommand: true,
        events: true,
      },
      {
        command: "Event closing",
        what: "Events close on their own 24 hours after they start; there's no close button. Items lock for everyone but officers, and people can still fix their attendance until the event is archived.",
        example: "The bot pings the event's creator and its item winners in the event channel 3 hours before it closes",
        note: "Chat about an event in its discussion thread; only the bot posts in the event channel.",
        notCommand: true,
        events: true,
      },
    ],
  },
];

/** The guide as one viewer sees it: event-only entries drop out when events are off for them, and empty categories go. */
export function commandGuideFor(showEvents: boolean, showDkp = false, showTimers = false): GuideCategory[] {
  return COMMAND_GUIDE.map((c) => ({
    ...c,
    commands: c.commands
      .filter((cmd) => (showEvents || !cmd.events) && (showDkp || !cmd.dkp) && (showTimers || !cmd.timers))
      .map(({ dkpNote, dkp: _dkp, timers: _timers, ...cmd }) => (showDkp && dkpNote ? { ...cmd, note: [cmd.note, dkpNote].filter(Boolean).join(" ") } : cmd)),
  })).filter((c) => c.commands.length > 0);
}
