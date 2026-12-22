import { redirect } from "next/navigation";

// HR and Admin change bank accounts (People → Pay); old links land on Payslips.
export default function Page() {
  redirect("/salary");
}
