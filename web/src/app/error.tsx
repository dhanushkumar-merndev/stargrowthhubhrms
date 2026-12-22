"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Art, Button } from "@/components/ui";

/** One page failed to draw: the menu stays, and the person can go on. */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="grid min-h-[60dvh] place-items-center p-8 text-center">
      <div className="grid max-w-sm place-items-center gap-4">
        <span className="grid size-[84px] place-items-center rounded-full bg-primary-soft">
          <Art name="error" size={36} />
        </span>
        <h1 className="display text-[30px]">This page did not open</h1>
        <p className="text-body-md text-text-secondary">Nothing you saved is lost. Please try again.</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button onClick={reset}>Try again</Button>
          <Link href="/home" className="press inline-flex min-h-12 items-center rounded-button px-4 font-semibold text-primary">
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}
