import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "@/components/ui";
import { LiveClient } from "@/lib/live";

afterEach(() => vi.unstubAllGlobals());

describe("live updates", () => {
  it("reconnect with the browser's own timer, which refuses to be called as a method", () => {
    const queued: (() => void)[] = [];
    vi.stubGlobal("setTimeout", function (this: unknown, fn: () => void) {
      if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
      return queued.push(fn);
    });
    const made: { readyState: number; onopen: null; onerror: ((e: Event) => void) | null; addEventListener: () => void; close: () => void }[] = [];
    const c = new LiveClient(() => {
      made.push({ readyState: 2, onopen: null, onerror: null, addEventListener: () => {}, close: () => {} });
      return made.at(-1)!;
    });
    c.subscribe(["x"], () => {});
    made[0].onerror!(new Event("error"));
    queued[0]();
    expect(made).toHaveLength(2);
  });
});

describe("Sheet", () => {
  function Demo() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        {open && <Sheet title="Hello" onClose={() => setOpen(false)}>Text</Sheet>}
      </>
    );
  }
  it("takes the keyboard, closes on Escape and gives the focus back", async () => {
    render(<Demo />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });
});
