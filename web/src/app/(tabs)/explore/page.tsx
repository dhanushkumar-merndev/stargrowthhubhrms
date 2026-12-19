import { redirect } from "next/navigation";

// Explore was merged into Actions; old links and bookmarks land there.
export default function ExplorePage() {
  redirect("/action");
}
