import { notFound } from "next/navigation";
import { MemberView } from "@/components/MemberView";
import { requireMember } from "@/lib/viewer";

export default async function MemberPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireMember();
  const { id } = await params;
  return <MemberView viewer={viewer} id={id} missing={notFound} />;
}
