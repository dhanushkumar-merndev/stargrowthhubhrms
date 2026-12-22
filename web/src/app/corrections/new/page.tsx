import { CorrectionForm } from "@/components/screens/request-forms";

export const metadata = { title: "Fix a punch · HRMS" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewCorrectionPage({ searchParams }: { searchParams: Promise<{ date?: string; fix?: string; edit?: string }> }) {
  const { date, fix, edit } = await searchParams;
  const valid = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
  return <CorrectionForm initialDate={valid} fix={valid && fix === "out" ? "out" : undefined} editId={edit && UUID.test(edit) ? edit : undefined} />;
}
