import Link from "next/link";
import { notFound } from "next/navigation";
import { featureEnabled, gameClassCode, gameRaceCode, gearSlotTotals, getGearSet, wantGearIcons } from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { GearBoard } from "@/components/GearBoard";
import { GearSetTags, NewGearSet } from "@/components/GearSetTags";
import { ShareGearSet } from "@/components/ShareGearSet";
import { deleteGearSetAction, renameGearSetAction } from "@/lib/gear-actions";
import { scoped } from "@/lib/site";
import { requireGearSets } from "@/lib/viewer";

/** One gear set of a character: the game's inventory layout around what the set adds. Everyone can look; the player (and officers) can change it. */
export default async function GearSetPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ set?: string | string[] }> }) {
  const viewer = await requireGearSets();
  const { id } = await params;
  const raw = (await searchParams).set;
  const setParam = Array.isArray(raw) ? raw[0] : raw;
  const setId = setParam === undefined || setParam === "" ? null : Number(setParam);
  if (setId !== null && (!Number.isInteger(setId) || setId <= 0)) notFound();
  const view = await scoped((db) => getGearSet(db, Number(id), setId));
  if (!view) notFound();
  const { character, set, sets, slots } = view;
  // Opening a gear set is what asks the bot for another look at icons its items are missing.
  const noIcon = Object.values(slots).filter((i) => i && !i.icon).map((i) => i!.id);
  if (noIcon.length) await scoped((db) => wantGearIcons(db, noIcon)).catch((err) => console.warn(`Icon re-check for gear set failed: ${(err as Error).message}`));
  // A set other than the Default can show how far it is from the Default set.
  const defaultSet = set.isDefault ? null : await scoped((db) => getGearSet(db, character.id, null));
  const defaultTotals = defaultSet ? gearSlotTotals(defaultSet.slots) : null;
  const isSelf = viewer.discordId === character.memberId;
  const canEdit = isSelf || viewer.access.isOfficer;
  const who = [character.raceName, character.className].filter(Boolean).join(" ");

  return (
    <>
      <p className="muted small">
        <Link href={isSelf ? "/characters" : `/members/${character.memberId}`}>← {isSelf ? "My characters" : character.memberName}</Link>
      </p>
      <div className="item-top">
        <h1>
          {character.name} <span className="muted small">{set.name} gear set</span>
        </h1>
      </div>
      <div className="gear-sets-bar">
        <GearSetTags characterId={character.id} sets={sets} current={set} />
        {canEdit ? <NewGearSet characterId={character.id} /> : null}
        {canEdit ? <ShareGearSet characterId={character.id} setId={set.id} setName={set.name} /> : null}
      </div>

      <GearBoard
        key={set.id ?? "default"}
        characterId={character.id}
        setId={set.id}
        initial={slots}
        canEdit={canEdit}
        itemsOn={featureEnabled(viewer.guild.settings, "items", viewer.access)}
        scrapeOn={featureEnabled(viewer.guild.settings, "itemScraping", viewer.access)}
        character={{ name: character.name, className: character.className, raceName: character.raceName, level: character.level }}
        defaultTotals={defaultTotals}
        filterNote={gameClassCode(character.className) || gameRaceCode(character.raceName) ? who : null}
      />

      {canEdit && !set.isDefault && set.id !== null ? (
        <div className="panel gear-manage">
          <ActionForm action={renameGearSetAction} className="row">
            <input type="hidden" name="characterId" value={character.id} />
            <input type="hidden" name="setId" value={set.id} />
            <label>
              Gear set name
              <input name="name" defaultValue={set.name} required maxLength={40} />
            </label>
            <Submit className="secondary">Rename</Submit>
          </ActionForm>
          <ActionForm action={deleteGearSetAction} confirm={`Remove the gear set ${set.name} from ${character.name}?`}>
            <input type="hidden" name="characterId" value={character.id} />
            <input type="hidden" name="setId" value={set.id} />
            <button type="submit" className="link danger small">
              Remove this gear set
            </button>
          </ActionForm>
        </div>
      ) : null}
    </>
  );
}
