import { AdminTabs } from "@/components/AdminTabs";
import { featureEnabled } from "@tn/core";
import { getViewer } from "@/lib/viewer";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  return (
    <>
      {viewer ? <AdminTabs access={viewer.access} backups={viewer.canManageBackups} dkp={featureEnabled(viewer.guild.settings, "dkp", viewer.access)} /> : null}
      {children}
    </>
  );
}
