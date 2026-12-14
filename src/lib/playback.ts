// Executed in the Meet tab's isolated world. Keep this function self-contained.
export async function meetOutputLabel(): Promise<string | null> {
  const sinks = new Set<string>();
  for (const player of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
    if (player.muted || player.volume === 0 || player.ended) continue;
    if (player.sinkId && player.sinkId !== "default") sinks.add(player.sinkId);
  }
  if (!sinks.size) return null;
  if (sinks.size !== 1) return "";
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.find((d) => d.kind === "audiooutput" && sinks.has(d.deviceId))?.label ?? "";
}

// Device IDs are scoped to the origin. Resolve the label again in the extension.
export const OUTPUT_ERROR =
  "Không xác định được loa của Meet. Hãy chọn cùng loa mặc định trên máy và trong Meet.";

export async function selectPlaybackDevice(ctx: AudioContext, label: string) {
  if (!("setSinkId" in ctx) || typeof ctx.setSinkId !== "function") throw new Error(OUTPUT_ERROR);
  const devices = await navigator.mediaDevices.enumerateDevices();
  const matches = devices.filter(
    (d) => d.kind === "audiooutput" && d.deviceId !== "default" && d.label === label,
  );
  if (!label || matches.length !== 1 || !matches[0].deviceId) throw new Error(OUTPUT_ERROR);
  try {
    await ctx.setSinkId(matches[0].deviceId);
  } catch {
    throw new Error(OUTPUT_ERROR);
  }
}
