import Link from "next/link";
import type { GearSetTag } from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { AddSkillToggle } from "@/components/CharacterClient";
import { createGearSetAction } from "@/lib/gear-actions";

export function gearSetHref(characterId: number, set: Pick<GearSetTag, "id" | "isDefault">) {
  return set.isDefault || set.id === null ? `/gear/${characterId}` : `/gear/${characterId}?set=${set.id}`;
}

/**
 * A character's gear sets as tags, each opening its page. A set with nothing
 * in it is greyed out: still a link, but not worth a look yet.
 */
export function GearSetTags({ characterId, sets, current }: { characterId: number; sets: GearSetTag[]; current?: GearSetTag }) {
  return (
    <ul className="skills gear-tags">
      {sets.map((s) => {
        const empty = s.itemCount === 0;
        const here = current && (current.id === s.id || (current.isDefault && s.isDefault));
        return (
          <li key={s.id ?? "default"} className={[empty ? "empty" : "", here ? "current" : ""].filter(Boolean).join(" ") || undefined}>
            <Link href={gearSetHref(characterId, s)} title={empty ? `${s.name}: nothing in it yet` : `${s.name}: ${s.itemCount} item${s.itemCount === 1 ? "" : "s"}`} aria-current={here ? "page" : undefined}>
              {s.name}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** "+ New gear set": asks for a name and whether to start empty or from the Default set. */
export function NewGearSet({ characterId }: { characterId: number }) {
  return (
    <AddSkillToggle label="+ New gear set">
      <ActionForm action={createGearSetAction} className="gear-new">
        <input type="hidden" name="characterId" value={characterId} />
        <input name="name" required maxLength={40} placeholder="Name, e.g. Fire resist" aria-label="Gear set name" autoFocus />
        <label className="check">
          <input type="radio" name="start" value="empty" defaultChecked /> Start with no items
        </label>
        <label className="check">
          <input type="radio" name="start" value="default" /> Start with the Default set&apos;s items
        </label>
        <Submit className="secondary">Create</Submit>
      </ActionForm>
    </AddSkillToggle>
  );
}
