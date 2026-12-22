import { redirect } from "next/navigation";

// The old staff directory; People (for HR and Admin) replaced it.
export default function Page() {
  redirect("/home");
}
