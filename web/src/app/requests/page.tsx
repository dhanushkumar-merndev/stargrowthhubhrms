import { redirect } from "next/navigation";

// My requests live beside applying for leave; old links and notices land there.
export default function RequestsPage() {
  redirect("/leave?tab=history");
}
