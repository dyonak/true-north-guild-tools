import type { Access } from "@tn/core";
import { NavLink } from "./NavLink";

/** Subtabs shown at the top of every Admin page. Tabs the viewer can't open are left out. */
export function AdminTabs({ access }: { access: Access }) {
  return (
    <nav className="subtabs" aria-label="Admin">
      {access.isOfficer ? (
        <>
          <NavLink href="/admin/audit" lock="officer">Audit log</NavLink>
          <NavLink href="/admin/import" lock="officer">Import</NavLink>
          <NavLink href="/admin/taxonomy" lock="officer">Taxonomy</NavLink>
        </>
      ) : null}
      {access.canManageSystem ? (
        <NavLink href="/admin/backups" lock="leader">Backups</NavLink>
      ) : null}
    </nav>
  );
}

/** Where the Admin tab lands: the first subtab this person can open. */
export function adminHome(access: Access) {
  return access.isOfficer ? "/admin/audit" : "/admin/backups";
}
