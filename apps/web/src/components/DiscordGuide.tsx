type GuideCommand = {
  command: string;
  what: string;
  example: string;
  note?: string;
};
type GuideSection = { title: string; commands: GuideCommand[] };

/** Every slash command the bot registers, with a usage example. Keep in sync with apps/bot/src/commands. */
const GUIDE: GuideSection[] = [
  {
    title: "Characters",
    commands: [
      {
        command: "/character add",
        what: "Add a character. Class, race, and level are optional.",
        example: "/character add name:Thorin class:Fighter race:Dwarf level:12",
        note: "Officers can add player:@someone to add a character for another member.",
      },
      {
        command: "/character edit",
        what: "Change a character's name, class, race, or level. Only the fields you fill in change.",
        example: "/character edit character:Thorin level:15",
        note: "Officers can add player:@someone to move the character to another member.",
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
    ],
  },
  {
    title: "Skills",
    commands: [
      {
        command: "/character skill set",
        what: "Set a tradeskill value on a character. Setting it again overwrites the old value.",
        example:
          "/character skill set character:Thorin skill:Carpentry value:186",
      },
      {
        command: "/character skill remove",
        what: "Remove a skill from a character.",
        example: "/character skill remove character:Thorin skill:Carpentry",
      },
    ],
  },
  {
    title: "Keys",
    commands: [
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
        what: "List the guild's keys with their wiki links. Raid keys are marked with crossed swords.",
        example: "/character key list",
        note: "Officers add and edit the key list on the website under Admin > Taxonomy.",
      },
    ],
  },
  {
    title: "Lookup",
    commands: [
      {
        command: "/who",
        what: "Look up a guild member by Discord name or by any of their character names.",
        example: "/who name:Thorin",
      },
    ],
  },
];

/** Event channels use buttons, not commands. Shown only when events are turned on for the viewer. */
const EVENTS_SECTION: GuideSection = {
  title: "Events",
  commands: [
    {
      command: "Going / Tentative / Can't make it",
      what: "Buttons on the pinned panel in each event channel. Pick a character in the private menu that opens; its class decides your role.",
      example: "Click Going, then pick Thorin",
      note: "Only Going takes a spot. If a role or the event is full you join the waitlist and get pinged when a spot opens. Clicking Interested on the Discord event does not sign you up.",
    },
    {
      command: "My attendance",
      what: "Fix your own attendance if you missed a voice checkpoint (On time, then every hour).",
      example: "Click My attendance, tick On time and Hour 1",
    },
    {
      command: "/event item add",
      what: "Record an item that dropped and the character who won it. Use it in the event's discussion thread (or channel) while the event is active; it doesn't work anywhere else. Officers and the event's creator only.",
      example: "/event item add item:Robe of Shifting Sand character:Thorin",
      note: "Paste a wiki link instead of a name to add a new item to the item list. Items lock when the event closes.",
    },
    {
      command: "/event item delete",
      what: "Delete an item recorded by mistake, while the event is still active. The list shows each item with who won it, so two of the same drop can be told apart. Officers and the event's creator only.",
      example: "/event item delete item:Robe of Shifting Sand → Thorin",
      note: "If the event has no items yet, the list says so and nothing is deleted.",
    },
    {
      command: "/item search",
      what: "Show an item's slot, flags, stats, who can use it and where it drops. Works in any channel.",
      example: "/item search item:Robe of Shifting Sand",
    },
    {
      command: "/pop",
      what: "A mob just spawned. With batphone:True it sends an @everyone batphone and opens a Single Raid Event with its own channel; with batphone:False it only marks the mob as up.",
      example: "/pop mob:Lord Ga'Duuz batphone:True",
    },
    {
      command: "/tod",
      what: "Record a mob's time of death, now or some minutes ago. Only mobs with a respawn time (set in Taxonomy) are listed. It's saved on the mob's raid event too.",
      example: "/tod mob:Lord Ga'Duuz minutes_ago:5",
      note: "If nobody records one, the first item added with /event item add sets it, or else the time the event closed (marked as rough).",
    },
    {
      command: "/batphone",
      what: "Send any message to the batphone channel with an @everyone ping, signed with your name.",
      example: "/batphone message:Train to Wyrm Lair in 10, bring fire resist",
    },
    {
      command: "/event list",
      what: "Shows running events, events starting in the next 24 hours, and mobs that are up or will be in their spawn window in that time. Only you see it.",
      example: "/event list",
      note: "Spawn windows come from a mob's last time of death (/tod) and its respawn ± variance in Taxonomy.",
    },
    {
      command: "/event type",
      what: "Changes the event's type, for example a Single Raid Event from a batphone that turned into an hourly raid. Use it in the event's discussion thread. Officers, the event's creator, or whoever sent the batphone.",
      example: "/event type type:Hourly Raid",
    },
    {
      command: "Event closing",
      what: "Events close on their own 24 hours after they start; there's no close button. Signups and items lock, and people can still fix their attendance until the event is archived.",
      example: "The bot warns in the event channel 3 hours before it closes",
      note: "Chat about an event in its discussion thread; only the bot posts in the event channel.",
    },
  ],
};

export function DiscordGuide({ showEvents = false }: { showEvents?: boolean }) {
  const sections = showEvents ? [...GUIDE, EVENTS_SECTION] : GUIDE;
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>Discord guide</h2>
      <p className="muted">
        These commands work in any channel, and only you see the bot&apos;s
        reply. Start typing a command and Discord suggests the options;
        character, class, race, skill, and key names autocomplete as you type.
        You can change your own characters; officers can change anyone&apos;s.
      </p>
      {sections.map((section) => (
        <section key={section.title} className="guide-section">
          <h3>{section.title}</h3>
          <table className="guide-table">
            <colgroup>
              <col style={{ width: "22%" }} />
              <col style={{ width: "40%" }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th>Command</th>
                <th>What it does</th>
                <th>Example</th>
              </tr>
            </thead>
            <tbody>
              {section.commands.map((c) => (
                <tr key={c.command}>
                  <td className="nowrap">
                    <code>{c.command}</code>
                  </td>
                  <td>
                    {c.what}
                    {c.note ? (
                      <div className="muted small">{c.note}</div>
                    ) : null}
                  </td>
                  <td>
                    <code>{c.example}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
