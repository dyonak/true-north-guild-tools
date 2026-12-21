import { redirect } from "next/navigation";

/** Timers live at the top of the Schedule tab. */
export default function TimersPage() {
  redirect("/schedule#timers");
}
