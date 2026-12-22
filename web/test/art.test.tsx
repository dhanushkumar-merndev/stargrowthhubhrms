import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { hasIcon } from "@/components/icons";
import { EmptyState } from "@/components/ui";

describe("EmptyState artwork", () => {
  it.each(["payslip", "documents", "leave", "office", "shift", "holiday", "outside", "audit", "inbox"])(
    "%s has its own icon instead of a broken image or the fallback",
    (art) => {
      const { container } = render(<EmptyState art={art} title="Nothing here yet" />);
      expect(hasIcon(art)).toBe(true);
      expect(container.querySelector("svg")).toBeInTheDocument();
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByText("Nothing here yet")).toBeVisible();
    },
  );
});
