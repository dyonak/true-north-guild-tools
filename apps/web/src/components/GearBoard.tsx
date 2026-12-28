"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  GEAR_LAYOUT,
  GEAR_SLOT_INFO,
  GEAR_STAT_GROUPS,
  gearEnchant,
  gearEnchantsFor,
  gearSlotTotals,
  type GearEnchant,
  type GearItem,
  type GearSlotKey,
  type GearStatKey,
} from "@tn/core/gear-math";
import { ItemCard } from "@/components/ItemLink";
import { setGearEnchantAction, setGearSlotAction } from "@/lib/gear-actions";

type Slots = Partial<Record<GearSlotKey, GearItem>>;

function Icon({ item, size }: { item: GearItem; size: number }) {
  // Without a picture (not fetched yet, or the wiki has none) the slot shows a question mark.
  if (!item.icon) {
    return (
      <span className="gear-noicon" style={{ width: size, height: size, fontSize: size * 0.6 }} aria-hidden>
        ?
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/api/item-icon/${encodeURIComponent(item.icon)}`} alt="" width={size} height={size} loading="lazy" />;
}

function Slot({
  slot,
  item,
  onOpen,
  active,
  canEdit,
  busy,
  onEnchant,
}: {
  slot: GearSlotKey;
  item: GearItem | undefined;
  onOpen: (slot: GearSlotKey) => void;
  active: boolean;
  canEdit: boolean;
  busy: boolean;
  /** Add Enchant (opens the list) or Remove Enchant, whichever the item's state calls for. */
  onEnchant: (slot: GearSlotKey, remove: boolean) => void;
}) {
  const label = GEAR_SLOT_INFO[slot].label;
  const enchant = gearEnchant(slot, item?.enchant);
  const enchantable = gearEnchantsFor(slot).length > 0;
  return (
    <div className={`gear-slot${item ? " filled" : ""}${active ? " active" : ""}${enchant ? " enchanted" : ""}`} data-slot={slot}>
      <button
        type="button"
        className="gear-slot-box"
        onClick={() => onOpen(slot)}
        aria-label={item ? `${label}: ${item.name}${enchant ? `, enchanted with ${enchant.label}` : ""}` : `${label}: empty`}
      >
        {item ? <Icon item={item} size={44} /> : null}
        {enchant ? (
          <span className="gear-enchant-mark" aria-hidden>
            ✦
          </span>
        ) : null}
      </button>
      <span className="gear-slot-label">{label}</span>
      {/* Pointing at (or tabbing to) a filled slot offers its enchant, on the side away from the stats card. */}
      {item && canEdit && enchantable ? (
        <button type="button" className="gear-enchant-menu" disabled={busy} onClick={() => onEnchant(slot, Boolean(enchant))}>
          {enchant ? "Remove Enchant" : "Add Enchant"}
        </button>
      ) : null}
      {/* Hovering (or tabbing to) a filled slot shows the item's stats card, as item names do elsewhere. */}
      {item ? <ItemCard item={item} enchant={enchant?.label} /> : null}
    </div>
  );
}

function Stat({ label, title, value }: { label: string; title?: string; value: number }) {
  return (
    <div className="gear-stat" title={title}>
      <span className="gear-stat-label">{label}</span>
      <span className={`gear-stat-value${value > 0 ? " up" : value < 0 ? " down" : ""}`}>{value > 0 ? `+${value}` : value}</span>
    </div>
  );
}

/**
 * A gear set laid out like the game's inventory window: slots around the
 * edge, what the set adds in the middle. Clicking a slot opens its picker
 * (for the player) or the item in it (for everyone else).
 */
export function GearBoard({
  characterId,
  setId: initialSetId,
  initial,
  canEdit,
  itemsOn,
  scrapeOn,
  character,
  filterNote,
  defaultTotals = null,
}: {
  characterId: number;
  /** Null while the Default set has never been edited. */
  setId: number | null;
  initial: Slots;
  canEdit: boolean;
  /** Whether item names can link to item pages (the Items tab is on for this viewer). */
  itemsOn: boolean;
  scrapeOn: boolean;
  character: { name: string; className: string | null; raceName: string | null; level: number | null };
  /** "Human Fighter": who the picker's list is filtered for, when we know the game's class or race. */
  filterNote: string | null;
  /** What the character's Default set adds, for sets other than the Default: turns on the "Relative to Default" tab. */
  defaultTotals?: Record<GearStatKey, number> | null;
}) {
  const [slots, setSlots] = useState<Slots>(initial);
  const [setId, setSetId] = useState(initialSetId);
  const [open, setOpen] = useState<GearSlotKey | null>(null);
  const [enchanting, setEnchanting] = useState<GearSlotKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"added" | "change">("added");
  const added = useMemo(() => gearSlotTotals(slots), [slots]);
  // "Relative to Default": this set's numbers less the Default set's, stat by stat.
  const totals = useMemo(() => {
    if (tab !== "change" || !defaultTotals) return added;
    return Object.fromEntries(Object.entries(added).map(([k, v]) => [k, v - (defaultTotals[k as GearStatKey] ?? 0)])) as typeof added;
  }, [added, defaultTotals, tab]);

  const withEnchant = (k: GearSlotKey, enchant: string | null) => setSlots((s) => (s[k] ? { ...s, [k]: { ...s[k]!, enchant } } : s));

  async function saveEnchant(k: GearSlotKey, enchant: string | null) {
    if (busy) return false;
    setBusy(true);
    setError(null);
    const r = await setGearEnchantAction({ characterId, setId, slot: k, enchant });
    setBusy(false);
    if ("error" in r) {
      setError(r.error);
      return false;
    }
    withEnchant(k, r.enchant);
    return true;
  }

  function onEnchant(k: GearSlotKey, remove: boolean) {
    if (remove) void saveEnchant(k, null);
    else {
      setOpen(null);
      setEnchanting(k);
    }
  }

  const slot = (k: GearSlotKey) => <Slot key={k} slot={k} item={slots[k]} onOpen={setOpen} active={open === k || enchanting === k} canEdit={canEdit} busy={busy} onEnchant={onEnchant} />;

  const [attrsLeft, attrsRight] = [GEAR_STAT_GROUPS.attributes.slice(0, 4), GEAR_STAT_GROUPS.attributes.slice(4)];

  return (
    <div className="gear-wrap">
      <div className="gear-board">
        <div className="gear-row top">{GEAR_LAYOUT.top.map(slot)}</div>
        <div className="gear-col left">{GEAR_LAYOUT.left.map(slot)}</div>
        <div className="gear-center">
          <div className="gear-who">
            <strong>{character.name}</strong>
            <span className="muted small">{[character.level ? `Level ${character.level}` : "Level ?", character.raceName, character.className].filter(Boolean).join(" · ")}</span>
          </div>
          {defaultTotals ? (
            <div className="gear-tabs" role="tablist" aria-label="What the numbers show">
              <button type="button" role="tab" aria-selected={tab === "added"} className={tab === "added" ? "on" : undefined} onClick={() => setTab("added")}>
                Added Stats
              </button>
              <button type="button" role="tab" aria-selected={tab === "change"} className={tab === "change" ? "on" : undefined} onClick={() => setTab("change")}>
                Relative to Default
              </button>
            </div>
          ) : (
            <h2>Added Stats</h2>
          )}
          <div className="gear-stats core">
            {GEAR_STAT_GROUPS.core.map((d) => (
              <Stat key={d.key} label={d.label} value={totals[d.key]} />
            ))}
          </div>
          <hr />
          <div className="gear-stats two">
            <div>
              {attrsLeft.map((d) => (
                <Stat key={d.key} label={d.label} title={d.title} value={totals[d.key]} />
              ))}
            </div>
            <div>
              {attrsRight.map((d) => (
                <Stat key={d.key} label={d.label} title={d.title} value={totals[d.key]} />
              ))}
            </div>
          </div>
          <hr />
          <h3>Resistances</h3>
          <div className="gear-stats two">
            <div>
              {GEAR_STAT_GROUPS.resists.slice(0, 4).map((d) => (
                <Stat key={d.key} label={d.label} title={d.title} value={totals[d.key]} />
              ))}
            </div>
            <div>
              {GEAR_STAT_GROUPS.resists.slice(4).map((d) => (
                <Stat key={d.key} label={d.label} title={d.title} value={totals[d.key]} />
              ))}
            </div>
          </div>
        </div>
        <div className="gear-col right">{GEAR_LAYOUT.right.map(slot)}</div>
        <div className="gear-row bottom">{GEAR_LAYOUT.bottom.map(slot)}</div>
      </div>
      {canEdit ? <p className="muted small gear-hint">Click a slot to add or change its item. Point at an item to add or remove its enchant.</p> : null}
      {error ? <p className="msg error">{error}</p> : null}

      {open ? (
        <SlotDialog
          key={open}
          slot={open}
          item={slots[open]}
          canEdit={canEdit}
          itemsOn={itemsOn}
          scrapeOn={scrapeOn}
          characterId={characterId}
          setId={setId}
          filterNote={filterNote}
          onEnchant={onEnchant}
          enchantBusy={busy}
          onClose={() => setOpen(null)}
          onSaved={(newSetId, item) => {
            setSetId(newSetId);
            setSlots((s) => {
              const next = { ...s };
              // The server keeps the enchant when the same item is picked again, and drops it for another item.
              if (item) next[open] = item;
              else delete next[open];
              return next;
            });
            setOpen(null);
          }}
        />
      ) : null}
      {enchanting && slots[enchanting] ? (
        <EnchantDialog
          key={`enchant-${enchanting}`}
          slot={enchanting}
          item={slots[enchanting]!}
          busy={busy}
          error={error}
          onClose={() => {
            setEnchanting(null);
            setError(null);
          }}
          onPick={async (e) => {
            if (await saveEnchant(enchanting, e.id)) setEnchanting(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** The enchants an item in this slot can take: type to narrow the list, click one to put it on. */
function EnchantDialog({ slot, item, busy, error, onClose, onPick }: { slot: GearSlotKey; item: GearItem; busy: boolean; error: string | null; onClose: () => void; onPick: (e: GearEnchant) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const all = useMemo(() => gearEnchantsFor(slot), [slot]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter((e) => words.every((w) => e.label.toLowerCase().includes(w)));

  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} className="modal gear-dialog gear-enchant-dialog" onClose={onClose}>
      <h3 style={{ marginTop: 0 }}>Add Enchant</h3>
      <p className="muted small" style={{ marginTop: 0 }}>
        {item.name} · {GEAR_SLOT_INFO[slot].label}
      </p>
      <input
        className="gear-search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          // Enter takes the only match left, so typing "wis" and Enter is enough.
          if (e.key === "Enter" && shown.length === 1) {
            e.preventDefault();
            onPick(shown[0]!);
          }
        }}
        placeholder="Type to filter, such as Wisdom"
        aria-label="Filter enchants"
        autoFocus
        autoComplete="off"
      />
      <ul className="gear-results gear-enchants">
        {shown.map((e) => (
          <li key={e.id}>
            <button type="button" disabled={busy} onClick={() => onPick(e)}>
              {e.label}
            </button>
          </li>
        ))}
        {!shown.length ? <li className="muted small">No enchant for {GEAR_SLOT_INFO[slot].label.toLowerCase()} items matches.</li> : null}
      </ul>
      <p className="muted small" style={{ margin: 0 }}>
        Only the Greater and Exceptional Enchanting scrolls made for this kind of item are listed.
      </p>
      {error ? <p className="msg error">{error}</p> : null}
      <div className="modal-actions">
        <span className="spacer" />
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  );
}

function SlotDialog({
  slot,
  item,
  canEdit,
  itemsOn,
  scrapeOn,
  characterId,
  setId,
  filterNote,
  onEnchant,
  enchantBusy,
  onClose,
  onSaved,
}: {
  slot: GearSlotKey;
  item: GearItem | undefined;
  canEdit: boolean;
  itemsOn: boolean;
  /** Whether wiki links this person posts in Discord are read into the item list. */
  scrapeOn: boolean;
  characterId: number;
  setId: number | null;
  filterNote: string | null;
  onEnchant: (slot: GearSlotKey, remove: boolean) => void;
  enchantBusy: boolean;
  onClose: () => void;
  onSaved: (setId: number, item: GearItem | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<GearItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<GearItem | null>(null);
  const label = GEAR_SLOT_INFO[slot].label;
  const enchant = gearEnchant(slot, item?.enchant);
  const enchantable = gearEnchantsFor(slot).length > 0;

  useEffect(() => dialog.current?.showModal(), []);

  // The list follows what's typed, a moment after typing stops.
  useEffect(() => {
    if (!canEdit) return;
    const ctl = new AbortController();
    const timer = setTimeout(
      async () => {
        try {
          const res = await fetch(`/api/gear-items?character=${characterId}&slot=${slot}&q=${encodeURIComponent(q)}`, { signal: ctl.signal });
          if (!res.ok) throw new Error(String(res.status));
          setResults(((await res.json()) as { items: GearItem[] }).items);
        } catch (err) {
          if ((err as Error).name !== "AbortError") setResults([]);
        }
      },
      q ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [q, canEdit, characterId, slot]);

  async function save(itemId: number | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await setGearSlotAction({ characterId, setId, slot, itemId });
    setBusy(false);
    if ("error" in r) setError(r.error);
    else onSaved(r.setId, r.item);
  }

  return (
    <dialog ref={dialog} className="modal gear-dialog" onClose={onClose}>
      <h3 style={{ marginTop: 0 }}>{label}</h3>
      {item ? (
        <div className="gear-current">
          <span className="item-link">
            <Icon item={item} size={44} />
            <ItemCard item={item} enchant={enchant?.label} />
          </span>
          <div>
            {itemsOn ? <Link href={`/items/${item.id}`}>{item.name}</Link> : <strong>{item.name}</strong>}
            <div className="muted small">{item.summary || "No stats"}</div>
            {enchant || (canEdit && enchantable) ? (
              <div className="small gear-current-enchant">
                {enchant ? <span className="gear-enchant-name">✦ {enchant.label}</span> : null}
                {canEdit && enchantable ? (
                  <button type="button" className="link small" disabled={busy || enchantBusy} onClick={() => onEnchant(slot, Boolean(enchant))}>
                    {enchant ? "Remove Enchant" : "Add Enchant"}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          {canEdit ? (
            <button type="button" className="link danger small" disabled={busy} onClick={() => save(null)}>
              Remove
            </button>
          ) : null}
        </div>
      ) : (
        <p className="muted">Nothing in this slot.</p>
      )}
      {canEdit ? (
        <>
          <input
            className="gear-search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${label.toLowerCase()} items`}
            aria-label={`Search ${label.toLowerCase()} items`}
            autoFocus
            autoComplete="off"
          />
          <div className="gear-pick">
          <ul className="gear-results" aria-busy={results === null}>
            {(results ?? []).map((r) => (
              <li key={r.id}>
                <button type="button" disabled={busy || r.id === item?.id} onClick={() => save(r.id)} onMouseEnter={() => setPreview(r)} onFocus={() => setPreview(r)}>
                  <Icon item={r} size={32} />
                  <span>
                    <span className="gear-result-name">{r.name}</span>
                    <span className="muted small">{r.summary || "No stats"}</span>
                  </span>
                </button>
              </li>
            ))}
            {results && !results.length ? <li className="muted small">No {label.toLowerCase()} items match{filterNote ? ` for a ${filterNote}` : ""}.</li> : null}
          </ul>
          <div className="gear-preview">{preview ? <ItemCard item={preview} /> : <span className="muted small">Point at an item to see its stats.</span>}</div>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            {filterNote ? `Only ${label.toLowerCase()} items a ${filterNote} can use are listed.` : `Only ${label.toLowerCase()} items are listed.`}
          </p>
          <details className="gear-missing small">
            <summary>Can&apos;t find your item?</summary>
            {scrapeOn ? (
              <ol>
                <li>Make sure the item has a page on the wiki, with its slot{filterNote ? ", classes and races" : ""} filled in. Add it if it isn&apos;t there.</li>
                <li>Copy the address of that wiki page (not the in-game item link) and post it in any of our Discord channels. The bot reads the page and adds the item, usually within a minute.</li>
                <li>Search this slot again.</li>
              </ol>
            ) : (
              <p>
                The item list comes from the wiki. Make sure the item has a wiki page with its slot filled in, then ask a Guild Leader or Guild Admin to add it: item links posted in Discord aren&apos;t being read for
                your role right now.
              </p>
            )}
            <p className="muted">An item also stays out of this list when its wiki page gives no slot, or says this character&apos;s class or race can&apos;t use it.</p>
          </details>
        </>
      ) : null}
      {error ? <p className="msg error">{error}</p> : null}
      <div className="modal-actions">
        <span className="spacer" />
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  );
}
