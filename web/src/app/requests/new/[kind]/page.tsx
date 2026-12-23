import { notFound } from "next/navigation";
import { AttendanceRequestForm, ExpenseForm, PermissionForm } from "@/components/screens/request-forms";

export const metadata = { title: "New request · HRMS" };

const KINDS = { wfh: "wfh", late: "late_excuse", late_excuse: "late_excuse", "comp-off": "comp_off", comp_off: "comp_off", permission: "permission", expense: "expense" } as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string }>;
  searchParams: Promise<{ date?: string; edit?: string }>;
}) {
  const [{ kind }, { date, edit }] = await Promise.all([params, searchParams]);
  const k = KINDS[kind as keyof typeof KINDS];
  if (!k) notFound();
  const initialDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  const editId = edit && UUID.test(edit) ? edit : undefined;
  if (k === "expense") return <ExpenseForm editId={editId} />;
  return k === "permission" ? <PermissionForm initialDate={initialDate} editId={editId} /> : <AttendanceRequestForm kind={k} initialDate={initialDate} editId={editId} />;
}
