import { commandGuideFor } from "@tn/core";

/** The same guide /polarishelp shows in Discord, grouped General, Timers & Tracking, Character, Event. Every section starts collapsed. */
export function DiscordGuide({ showEvents = false, showDkp = false, showTimers = false }: { showEvents?: boolean; showDkp?: boolean; showTimers?: boolean }) {
  const sections = commandGuideFor(showEvents, showDkp, showTimers);
  return (
    <div className="panel">
      <h2 style={{ marginTop: 0 }}>Discord guide</h2>
      <p className="muted">
        These commands work in any channel, and only you see the bot&apos;s
        reply. Start typing a command and Discord suggests the options;
        character, class, race, skill, and key names autocomplete as you type.
        You can change your own characters; officers can change anyone&apos;s.
        Type <code>/polarishelp</code> in Discord for this list there.
      </p>
      {sections.map((section) => (
        <details key={section.id} className="fold guide-section">
          <summary>
            <h3>{section.title}</h3>
          </summary>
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
        </details>
      ))}
    </div>
  );
}
