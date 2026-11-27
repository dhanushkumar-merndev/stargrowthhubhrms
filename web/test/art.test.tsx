import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EmptyState } from "@/components/ui";

describe("EmptyState artwork", () => {
  it.each(["payslip", "documents", "leave", "office", "shift", "holiday", "outside", "audit", "inbox"])(
    "%s renders a shipped SVG instead of a broken image",
    (art) => {
      const { container } = render(<EmptyState art={art} title="Nothing here yet" />);
      const image = container.querySelector("img")!;
      const src = image.getAttribute("src")!;
      const file = resolve("public", `.${src}`);

      expect(existsSync(file), `Missing artwork: ${src}`).toBe(true);
      const svg = new DOMParser().parseFromString(readFileSync(file, "utf8"), "image/svg+xml");
      expect(svg.querySelector("parsererror")).toBeNull();
      expect(svg.documentElement.localName).toBe("svg");
      expect(screen.getByText("Nothing here yet")).toBeVisible();
      expect(image).toHaveAttribute("width", "72");
      expect(image).toHaveAttribute("height", "72");
    },
  );
});
