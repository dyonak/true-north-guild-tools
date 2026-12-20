import { GAME_CLASSES, GAME_RACES, listItemRows, STAT_COLUMNS } from "@tn/core";
import { ItemTable } from "@/components/ItemTable";
import { scoped } from "@/lib/site";
import { requireItems } from "@/lib/viewer";

export const metadata = { title: "Items" };

export default async function ItemsPage() {
  await requireItems();
  const rows = await scoped((db) => listItemRows(db));
  const columns = STAT_COLUMNS.map((c) => ({ key: c.key, label: c.label, title: "title" in c ? c.title : undefined }));
  return (
    <>
      <h1>Items</h1>
      <ItemTable rows={rows} columns={columns} classes={GAME_CLASSES} races={GAME_RACES} />
    </>
  );
}
