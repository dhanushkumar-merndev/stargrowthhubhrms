import { Action } from "@/components/screens/action";

export const metadata = { title: "Actions · HRMS" };

export default async function ActionPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  return <Action tab={tab} />;
}
