import Link from "next/link";

const FEATURES = [
  { title: "Roster that keeps itself current", body: "Members, characters, classes, races and crafting skills, synced with your Discord roles. Departed members are marked automatically." },
  { title: "A Discord bot your guild already knows", body: "/character and /who work in any channel. Every change, from Discord or the web, lands in one private audit feed." },
  { title: "Your guild's own site", body: "yourguild.dkphall.com out of the box, or point your own domain at it. Officers get the admin tools; everyone else sees what they need." },
  { title: "Events and DKP, coming next", body: "Event channels, attendance, mob timers and an append-only DKP ledger with bids and item history." },
];

const PLANS = [
  { name: "Free", price: "$0", note: "forever", items: ["Roster for guilds under 100 members", "Discord bot and audit feed", "yourguild.dkphall.com"] },
  { name: "Roster Unlimited", price: "$5", note: "per month", items: ["Everything in Free", "No member limit", "Use your own domain"] },
  { name: "DKP", price: "Soon", note: "", items: ["Events and attendance", "DKP ledger, bids and items", "Mob timers"] },
];

/** The DKPHall front page. */
export function Landing({ loggedIn }: { loggedIn: boolean }) {
  return (
    <>
      <section className="hero">
        <h1>Guild tools for multiplayer games</h1>
        <p className="muted">Roster, Discord bot, events and DKP for your guild, on a site with your guild&apos;s name on it.</p>
        <div className="row" style={{ justifyContent: "center" }}>
          <Link className="button discord" href={loggedIn ? "/account" : "/login"}>{loggedIn ? "Your guilds" : "Log in with Discord"}</Link>
          <a className="button secondary-link" href="#pricing">See pricing</a>
        </div>
      </section>
      <div className="grid">
        {FEATURES.map((f) => (
          <div key={f.title} className="panel">
            <h2 style={{ marginTop: 0 }}>{f.title}</h2>
            <p className="muted">{f.body}</p>
          </div>
        ))}
      </div>
      <h2 id="pricing">Pricing</h2>
      <div className="grid">
        {PLANS.map((p) => (
          <div key={p.name} className="panel plan">
            <h3>{p.name}</h3>
            <div className="stat">
              {p.price} <span className="muted small">{p.note}</span>
            </div>
            <ul>
              {p.items.map((i) => (
                <li key={i}>{i}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="muted small center-text">Guild sign-up opens soon. DKPHall is an independent tool and is not affiliated with the makers of any specific multiplayer online game.</p>
    </>
  );
}
