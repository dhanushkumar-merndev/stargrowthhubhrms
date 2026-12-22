import { redirect } from "next/navigation";

// Home → Team shows the same numbers; old links land there.
export default function Page() {
  redirect("/home");
}
