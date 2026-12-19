import { Directory } from "@/components/screens/people";

export const metadata = { title: "People · HRMS" };

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; team?: string; page?: string }> }) {
  return <Directory initial={await searchParams} />;
}
