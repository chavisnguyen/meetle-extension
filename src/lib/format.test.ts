import { describe, expect, it } from "vite-plus/test";
import { formatBytes, formatClock } from "./format";

describe("formatClock", () => {
  it("shows minutes and seconds under an hour", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(75_000)).toBe("1:15");
  });
  it("adds hours from 60 minutes", () => {
    expect(formatClock(3_725_000)).toBe("1:02:05");
  });
  it("never goes negative", () => {
    expect(formatClock(-5000)).toBe("0:00");
  });
});

describe("formatBytes", () => {
  it("scales the unit", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(523_000_000)).toBe("499 MB");
    expect(formatBytes(2 * 1024 ** 3)).toBe("2,0 GB");
  });
});
