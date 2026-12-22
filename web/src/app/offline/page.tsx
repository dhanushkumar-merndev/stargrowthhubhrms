import { Art } from "@/components/ui";

export const dynamic = "force-static";

export default function Offline() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-4 px-page text-center">
      <span className="grid size-[92px] place-items-center rounded-full bg-primary-soft">
        <Art name="cloud_off" size={40} />
      </span>
      <h1 className="display text-[34px]">You are offline</h1>
      <p className="text-body-md text-text-secondary">
        Connect to the internet to punch, apply for leave or see the latest data.
      </p>
    </main>
  );
}
