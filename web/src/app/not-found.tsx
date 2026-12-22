import Link from "next/link";
import { Art } from "@/components/ui";

// NotAvailableScreen: features of later phases land here until they ship.
export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-8 text-center">
      <div className="grid max-w-sm place-items-center gap-4">
        <span className="grid size-[92px] place-items-center rounded-full bg-primary-soft">
          <Art name="construction" size={40} />
        </span>
        <h1 className="display text-[34px]">Not available yet</h1>
        <p className="text-body-md text-text-secondary">This part of HRMS is not on the web yet. It is coming soon.</p>
        <Link href="/home" className="press inline-flex min-h-[52px] items-center rounded-button bg-primary px-6 font-semibold text-white">
          Go home
        </Link>
      </div>
    </main>
  );
}
