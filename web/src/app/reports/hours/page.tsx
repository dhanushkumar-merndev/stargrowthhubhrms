import { HoursReport } from "@/components/screens/hours-report";

export const metadata = { title: "Hours report · HRMS" };

export default async function HoursReportPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; page?: string }> }) {
  return <HoursReport initial={await searchParams} />;
}
