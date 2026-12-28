import { expect, test } from "vite-plus/test";
import { meetMicMuted } from "./meetmic";

const page = (...buttons: [icon: string, flag?: string][]) =>
  ({
    querySelectorAll: () =>
      buttons.map(([icon, flag]) => ({
        querySelectorAll: () => [{ textContent: icon }],
        getAttribute: () => flag ?? null,
      })),
  }) as unknown as Document;

test("a muted student's tile before the teacher's button does not mute the teacher", () => {
  expect(meetMicMuted(page(["mic_off"], ["mic", "false"]))).toBe(false);
  expect(meetMicMuted(page(["mic_off"], ["mic"]))).toBe(false);
  expect(meetMicMuted(page(["mic_off", "true"], ["mic", "false"]))).toBe(false);
});
test("the teacher's own button mutes", () => {
  expect(meetMicMuted(page(["mic"], ["mic_off", "true"]))).toBe(true);
  expect(meetMicMuted(page(["mic_off"]))).toBe(true);
  expect(meetMicMuted(page(["call_end"]))).toBeUndefined();
});
