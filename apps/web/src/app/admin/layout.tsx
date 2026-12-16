import { AdminTabs } from "@/components/AdminTabs";
import { getViewer } from "@/lib/viewer";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  return (
    <>
      {viewer ? <AdminTabs access={viewer.access} /> : null}
      {children}
    </>
  );
}
