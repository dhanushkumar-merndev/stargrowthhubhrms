import { redirect } from "next/navigation";

// Explore was dropped; old links and bookmarks land on Home.
export default function ExplorePage() {
  redirect("/home");
}
