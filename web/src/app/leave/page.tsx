import { redirect } from "next/navigation";
import { LeaveHub } from "@/components/screens/leave-hub";

export const metadata = { title: "Leave & requests · HRMS" };

export default async function LeavePage({ searchParams }: { searchParams: Promise<{ tab?: string; ask?: string }> }) {
  const { tab, ask } = await searchParams;
  if (tab === "holidays") redirect("/holidays"); // the old Holidays tab is the Calendar page
  if (tab === "wfh") redirect("/leave?ask=wfh");
  return <LeaveHub tab={tab} ask={ask} />;
}
