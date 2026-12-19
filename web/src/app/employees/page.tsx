import { EmployeesList } from "@/components/screens/employees";

export const metadata = { title: "Employees · HRMS" };

export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  return <EmployeesList initial={await searchParams} />;
}
