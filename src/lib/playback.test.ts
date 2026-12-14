import { afterEach, expect, it, vi } from "vite-plus/test";
import { meetOutputLabel, OUTPUT_ERROR, selectPlaybackDevice } from "./playback";

const output = (deviceId: string) => ({ kind: "audiooutput", label: "Headset", deviceId });
function setup(players: object[], devices: object[]) {
  vi.stubGlobal("document", { querySelectorAll: () => players });
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => devices } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps Meet's headset even when the default speaker differs and IDs change by origin", async () => {
  setup(
    [{ sinkId: "meet-id" }, { sinkId: "meet-id" }, { muted: true, sinkId: "other" }],
    [output("meet-id")],
  );
  const label = await meetOutputLabel();
  expect(label).toBe("Headset");
  setup([], [output("default"), output("extension-id"), { ...output("mic"), kind: "audioinput" }]);
  const setSinkId = vi.fn();
  await selectPlaybackDevice({ setSinkId } as unknown as AudioContext, label!);
  expect(setSinkId).toHaveBeenCalledWith("extension-id");
});

it("keeps default playback when no explicit output is selected", async () => {
  setup([{ sinkId: "" }, { sinkId: "default" }, { volume: 0, sinkId: "other" }], []);
  expect(await meetOutputLabel()).toBeNull();
});

it("rejects conflicting outputs or a missing device instead of guessing", async () => {
  setup([{ sinkId: "a" }, { sinkId: "b" }], []);
  expect(await meetOutputLabel()).toBe("");
  setup([{ sinkId: "missing" }], []);
  expect(await meetOutputLabel()).toBe("");
  const setSinkId = vi.fn();
  const ctx = { setSinkId } as unknown as AudioContext;
  await expect(selectPlaybackDevice(ctx, "Headset")).rejects.toThrow(OUTPUT_ERROR);
  setup([], [output("a"), output("b")]);
  await expect(selectPlaybackDevice(ctx, "Headset")).rejects.toThrow(OUTPUT_ERROR);
  expect(setSinkId).not.toHaveBeenCalled();
});
