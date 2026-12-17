import type { ClassGroup, RoleSlot } from "@tn/core";

/** Required and allowed counts per event role, as form fields slot.<groupId>.required / .allowed. */
export function RoleSlotsFields({ groups, slots }: { groups: ClassGroup[]; slots: RoleSlot[] }) {
  return (
    <table className="slots">
      <thead>
        <tr>
          <th>Role</th>
          <th>Required</th>
          <th>Allowed</th>
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => {
          const s = slots.find((x) => x.groupId === g.id);
          return (
            <tr key={g.id}>
              <td>{g.name}</td>
              <td>
                <input name={`slot.${g.id}.required`} type="number" min={0} max={100} defaultValue={s?.required || ""} placeholder="0" aria-label={`${g.name} required`} />
              </td>
              <td>
                <input name={`slot.${g.id}.allowed`} type="number" min={0} max={100} defaultValue={s?.allowed ?? ""} placeholder="any" aria-label={`${g.name} allowed`} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
