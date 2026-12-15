import { listCatalog, listMemberCharacters } from "@tn/core";
import { getDb } from "@tn/db";
import { AddCharacterForm, CharacterCards } from "@/components/CharacterCards";
import { requireMember } from "@/lib/viewer";

export default async function MyCharacters() {
  const viewer = await requireMember();
  const db = getDb();
  const [catalog, chars] = await Promise.all([listCatalog(db), listMemberCharacters(db, viewer.discordId)]);
  return (
    <>
      <h1>My characters</h1>
      <AddCharacterForm catalog={catalog} />
      <CharacterCards characters={chars} catalog={catalog} canEdit isOfficer={false} />
    </>
  );
}
