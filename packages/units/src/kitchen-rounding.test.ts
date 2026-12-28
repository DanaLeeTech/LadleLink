import { describe, expect, it } from "vitest";
import { roundQuantity } from "./format.js";

describe("kitchen-friendly gram and ml rounding", () => {
  it("rounds converted amounts to sensible kitchen numbers", () => {
    expect(roundQuantity(40.4, "g")).toBe(40);
    expect(roundQuantity(6.78, "g")).toBe(7);
    expect(roundQuantity(6.09, "g")).toBe(6);
    expect(roundQuantity(2.03, "g")).toBe(2);
    expect(roundQuantity(29.6, "ml")).toBe(30);
  });

  it("keeps small spice amounts usable", () => {
    expect(roundQuantity(0.62, "g")).toBe(0.6);
    expect(roundQuantity(1.25, "g")).toBe(1.3);
    expect(roundQuantity(0.02, "g")).toBe(0.1);
  });
});
