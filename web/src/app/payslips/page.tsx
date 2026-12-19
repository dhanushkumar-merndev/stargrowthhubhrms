import { redirect } from "next/navigation";

// Payslips now live inside My salary; old links and notifications land there.
export default function Page() {
  redirect("/salary");
}
