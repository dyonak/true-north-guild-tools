import { redirect } from "next/navigation";

/** The member list was folded into the roster; keep old links working. */
export default function Members() {
  redirect("/roster");
}
