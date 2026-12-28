// End to end, the real recording path: a stand-in Meet page with a real WebRTC call (the teacher sends a 440 Hz tone,
// the student's side, in an iframe, sends 880 Hz), recorded through the shared tab, meet-main.ts, meet-relay.ts and the
// offscreen page. Then the file's sound is measured, second by second, with ffmpeg:
//   0-4 s   both tones
//   4-8 s   Meet's mic button says muted (the track still sends): the student only
//   8-12 s  the button is back on but Meet stopped sending (replaceTrack(null)): the student only
//   12-16 s both tones again
// The student's sound is only what the tab plays, as in the real Meet, where the received tracks gave nothing.
// Needs ffmpeg. Chrome's own dialog is accepted by --auto-accept-this-tab-capture.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { chromium } from "playwright";

const ID = "aajgajillngiplhejehdipnapoimbpmk"; // fixed by the manifest's key
const MEET = "https://meet.google.com/abc-defg-hij";
const PAGE = `<!doctype html><meta charset="utf-8">
<button><i class="google-symbols">mic_off</i></button><!-- a muted student's tile, first in the page as in Meet -->
<button id="mic" data-is-muted="false"><i class="google-symbols">mic</i></button>
<iframe id="peer" srcdoc="<p>student</p>"></iframe>
<script>
const tone = (ctx, f) => {
  const o = ctx.createOscillator(); o.frequency.value = f;
  const d = ctx.createMediaStreamDestination(); o.connect(d); o.start();
  return d.stream.getAudioTracks()[0];
};
window.call = async () => {
  const peer = document.getElementById("peer").contentWindow; // not hooked: only the top page is Meet's own
  const me = tone(new AudioContext(), 440);
  const a = new RTCPeerConnection(), b = new peer.RTCPeerConnection();
  a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate);
  b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate);
  window.sender = a.addTrack(me);
  b.addTrack(tone(new peer.AudioContext(), 880));
  a.ontrack = (e) => { const el = new Audio(); el.srcObject = new MediaStream([e.track]); el.play(); };
  b.ontrack = (e) => { const el = new peer.Audio(); el.srcObject = new peer.MediaStream([e.track]); el.muted = true; el.play(); };
  await a.setLocalDescription(); await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription(); await a.setRemoteDescription(b.localDescription);
  window.me = me;
};
window.button = (muted) => {
  const b = document.getElementById("mic");
  b.dataset.isMuted = String(muted);
  b.firstChild.textContent = muted ? "mic_off" : "mic";
};
</script>`;

const dist = new URL("../dist", import.meta.url).pathname;
const context = await chromium.launchPersistentContext("", {
  channel: "chromium",
  headless: false, // a headless Chrome shares the tab without its sound
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    "--auto-accept-this-tab-capture",
    "--autoplay-policy=no-user-gesture-required",
  ],
});
await context.route("https://meet.google.com/**", (r) =>
  r.fulfill({ contentType: "text/html", body: PAGE }),
);
const meet = await context.newPage();
await meet.goto(MEET);
await meet.evaluate(() => (window as unknown as { call: () => Promise<void> }).call());
const ext = await context.newPage();
await ext.goto(`chrome-extension://${ID}/popup.html`);

const starting = ext.evaluate(async (url) => {
  const [tab] = await chrome.tabs.query({ url: `${url}*` });
  return chrome.runtime.sendMessage({
    type: "start",
    tab: { id: tab.id, url: tab.url },
    sessionId: "",
    label: "e2e",
  });
}, MEET);
await meet.bringToFront(); // Chrome shares a tab only from the one in front, as the teacher has it
await meet.getByRole("button", { name: "Bắt đầu ghi" }).click();
const started = await starting;
assert.deepEqual(started, { ok: true }, `the recording starts (${JSON.stringify(started)})`);
const wait = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
type Win = { button: (m: boolean) => void; sender: RTCRtpSender; me: MediaStreamTrack };
await wait(4);
await meet.evaluate(() => (window as unknown as Win).button(true));
await wait(4);
await meet.evaluate(async () => {
  const w = window as unknown as Win;
  w.button(false);
  await w.sender.replaceTrack(null);
});
await wait(4);
await meet.evaluate(() =>
  (window as unknown as Win).sender.replaceTrack((window as unknown as Win).me),
);
await wait(4);
await ext.evaluate(() => chrome.runtime.sendMessage({ type: "stop" }));
await wait(2);

const b64 = await ext.evaluate(async () => {
  const db = await new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open("meetle", 1);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const all = <T>(store: string) =>
    new Promise<T[]>((res) => {
      const q = db.transaction(store).objectStore(store).getAll();
      q.onsuccess = () => res(q.result as T[]);
    });
  const metas = await all<{ sid: string; state: string }>("meta");
  if (metas.length !== 1 || metas[0].state !== "ready") return `meta: ${JSON.stringify(metas)}`;
  const chunks = (await all<{ sid: string; seq: number; blob: Blob }>("chunks")).sort(
    (x, y) => x.seq - y.seq,
  );
  const bytes = new Uint8Array(await new Blob(chunks.map((c) => c.blob)).arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
});
await context.close();
assert.ok(!b64.startsWith("meta:"), b64.slice(0, 200));
const file = `${mkdtempSync(`${tmpdir()}/meetle-meet-`)}/rec.mp4`;
writeFileSync(file, Buffer.from(b64, "base64"));

/** Loudness (dB) of one tone, per second of the file. */
const level = (hz: number) => {
  const out = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-af",
      `bandpass=f=${hz}:w=60,asetnsamples=48000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
      "-f",
      "null",
      "-",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return [...out.matchAll(/RMS_level=(-?[\d.inf]+)/g)].map((m) => Math.round(Number(m[1])));
};
const teacher = level(440);
const student = level(880);
console.log("teacher dB per second", teacher.join(" "));
console.log("student dB per second", student.join(" "));
assert.ok(teacher.length >= 15 && student.length >= 15, "about 16 s of sound");
const on = (v: number) => v > -20; // a tone is about -3 dB; the other one leaking through the filter about -42
const at = (xs: number[], from: number, to: number) => xs.slice(from, to);
assert.ok(at(student, 1, 15).every(on), "the student is heard throughout");
assert.ok(at(teacher, 1, 3).every(on), "the teacher is heard");
assert.ok(!at(teacher, 5, 7).some(on), "muted by Meet's button: silent");
assert.ok(!at(teacher, 9, 11).some(on), "Meet sends nothing: silent");
assert.ok(at(teacher, 13, 15).every(on), "unmuted: heard again");
console.log("ok  real path: the shared tab + the teacher's sent audio; muted means silent", file);
