import { LeaveHub } from "@/components/screens/leave-hub";

export const metadata = { title: "Leave & holidays · HRMS" };

export default async function LeavePage({ searchParams }: { searchParams: Promise<{ tab?: string; year?: string }> }) {
  const { tab, year } = await searchParams;
  const y = year && /^\d{4}$/.test(year) ? Number(year) : undefined;
  return <LeaveHub tab={tab} year={y && y >= 2000 && y <= 2100 ? y : undefined} />;
}
