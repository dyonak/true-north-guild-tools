import { redirect } from "next/navigation";

/** Timers live on the Events tab, under the calendar. */
export default function TimersPage() {
  redirect("/schedule#timers");
}
