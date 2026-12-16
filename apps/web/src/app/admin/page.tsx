import { redirect } from "next/navigation";
import { adminHome } from "@/components/AdminTabs";
import { getViewer } from "@/lib/viewer";

export default async function AdminIndex() {
  const viewer = await getViewer();
  if (!viewer || !(viewer.access.isOfficer || viewer.canManageBackups)) redirect("/");
  redirect(adminHome(viewer.access, viewer.canManageBackups));
}
