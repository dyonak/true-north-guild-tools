import { listCatalog, listMemberCharacters } from "@tn/core";
import { scoped } from "@/lib/site";
import { AddCharacterForm, CharacterCards } from "@/components/CharacterCards";
import { requireMember } from "@/lib/viewer";

export default async function MyCharacters() {
  const viewer = await requireMember();
  const [catalog, chars] = await scoped((db) => Promise.all([listCatalog(db), listMemberCharacters(db, viewer.discordId)]));
  return (
    <>
      <h1>My characters</h1>
      <AddCharacterForm catalog={catalog} />
      <CharacterCards characters={chars} catalog={catalog} canEdit isOfficer={false} />
    </>
  );
}
