import type { Access } from "@tn/core";
import { NavLink } from "./NavLink";

/** Subtabs shown at the top of every Admin page: officer tabs first, then Guild Leader/Admin tabs. Tabs the viewer can't open are left out. */
export function AdminTabs({ access, backups, dkp = false }: { access: Access; backups: boolean; dkp?: boolean }) {
  return (
    <nav className="subtabs" aria-label="Admin">
      {access.isOfficer ? <NavLink href="/admin/audit" lock="officer">Audit log</NavLink> : null}
      {access.isOfficer && dkp ? <NavLink href="/admin/dkp" lock="officer">DKP Values</NavLink> : null}
      {access.isOfficer ? <NavLink href="/admin/taxonomy" lock="officer">Taxonomy</NavLink> : null}
      {access.canManageSystem ? <NavLink href="/admin/settings" lock="leader">Settings</NavLink> : null}
      {access.canManageSystem ? <NavLink href="/admin/import" lock="leader">Import</NavLink> : null}
      {backups ? <NavLink href="/admin/backups" lock="leader">Backups</NavLink> : null}
    </nav>
  );
}

/** Where the Admin tab lands: the first subtab this person can open. */
export function adminHome(access: Access, backups: boolean) {
  return access.isOfficer ? "/admin/audit" : access.canManageSystem ? "/admin/settings" : backups ? "/admin/backups" : "/";
}
