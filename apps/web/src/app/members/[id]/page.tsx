import { notFound } from "next/navigation";
import { historyPageOf } from "@/components/DkpTransactions";
import { MemberView } from "@/components/MemberView";
import { requireMember } from "@/lib/viewer";

export default async function MemberPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ dkp?: string | string[] }> }) {
  const viewer = await requireMember();
  const { id } = await params;
  return <MemberView viewer={viewer} id={id} historyPage={historyPageOf((await searchParams).dkp)} missing={notFound} />;
}
