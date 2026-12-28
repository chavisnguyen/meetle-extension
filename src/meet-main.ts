// Runs in Meet's own page ("world": "MAIN"), before Meet's scripts, and records the lesson there:
// - the picture and the students: this tab, shared to itself with its sound (getDisplayMedia). Unlike
//   chrome.tabCapture this does not mute the tab, so nothing has to be played back (a playback through the speakers is
//   what students heard as echo). Chrome wants a click in the page and its own "Allow" for it, each time;
// - the teacher: the audio Meet sends, after Meet's own echo cancelling and silent while muted. The extension never
//   opens the microphone itself (as f3an/mova-flow-meet-recorder does).
// The students are not taken from the call's received tracks: in the real Meet those were silent (v1.1.0, v1.2.0).
// Talks to meet-relay.ts over window.postMessage: ← start | stop; → started | error {message} | chunk {data} |
// silent {on} | end.
// Self-contained on purpose: a content script cannot import (lib/meetmic.ts is inlined by the build).
import { meetMicMuted } from "./lib/meetmic";

const MIME = "video/mp4;codecs=avc1.64001F,mp4a.40.2"; // the same as offscreen.ts
const pcs = new Set<RTCPeerConnection>();
window.RTCPeerConnection = new Proxy(window.RTCPeerConnection, {
  construct(target, args, newTarget) {
    const pc = Reflect.construct(target, args, newTarget) as RTCPeerConnection;
    pcs.add(pc);
    return pc;
  },
});

const SILENT_AFTER = 120_000; // this long without any sound: tell the teacher
let rec: MediaRecorder | null = null;
const post = (m: object) => window.postMessage({ meetle: "page", ...m }, location.origin);

window.addEventListener("message", (e: MessageEvent<{ meetle?: string; type?: string }>) => {
  if (e.source !== window || e.data?.meetle !== "ext") return;
  if (e.data.type === "start")
    start().then(
      () => post({ type: "started" }),
      (err: unknown) =>
        post({ type: "error", message: err instanceof Error ? err.message : String(err) }),
    );
  if (e.data.type === "stop" && rec?.state === "recording") rec.stop();
});

/** A box in Meet's page. Built node by node: Meet's Trusted Types refuse innerHTML. */
function box(text: string, ...buttons: HTMLButtonElement[]) {
  document.getElementById("meetle-box")?.remove();
  const el = document.createElement("div");
  el.id = "meetle-box";
  el.style.cssText =
    "position:fixed;top:24px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:380px;padding:16px;border-radius:14px;background:#fff;color:#3b2a33;font:15px/1.45 system-ui,sans-serif;box-shadow:0 8px 40px #0008;text-align:center";
  const p = document.createElement("div");
  p.textContent = text;
  el.append(p, ...buttons);
  document.body.append(el);
  return el;
}

function button(text: string, main: boolean, onclick: () => void) {
  const b = document.createElement("button");
  b.textContent = text;
  b.style.cssText = `margin:12px 6px 0;padding:9px 18px;border:0;border-radius:10px;font:600 15px system-ui,sans-serif;cursor:pointer;${main ? "background:#b5476b;color:#fff" : "background:#eee;color:#3b2a33"}`;
  b.onclick = onclick;
  return b;
}

/** Shares this tab, sound included, to itself. Must be asked from a click in this page. */
async function shareTab() {
  const stream = await new Promise<MediaStream>((resolve, reject) => {
    const el = box(
      "Bấm Bắt đầu ghi, rồi chọn Cho phép trong hộp thoại của Chrome. Nhớ để bật mục âm thanh của thẻ.",
      button("Bắt đầu ghi", true, () => {
        el.remove();
        navigator.mediaDevices
          .getDisplayMedia({
            video: { width: { max: 1280 }, height: { max: 720 }, frameRate: { max: 15 } },
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              suppressLocalAudioPlayback: false,
            },
            preferCurrentTab: true,
            selfBrowserSurface: "include",
          } as DisplayMediaStreamOptions)
          .then(resolve, () => reject(new Error("Chưa ghi: cần bấm Cho phép để ghi tab này.")));
      }),
      button("Huỷ", false, () => {
        el.remove();
        reject(new Error("Đã huỷ, chưa ghi."));
      }),
    );
  });
  const surface = (stream.getVideoTracks()[0].getSettings() as { displaySurface?: string })
    .displaySurface;
  const why = !stream.getAudioTracks().length
    ? "Chưa ghi: mục âm thanh của thẻ đang tắt nên sẽ mất tiếng học viên. Bấm Ghi lại và bật mục đó."
    : surface && surface !== "browser"
      ? "Chưa ghi: hãy chọn đúng thẻ Meet này."
      : "";
  if (why) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error(why);
  }
  return stream;
}

/** The audio tracks Meet sends (the teacher), live right now. */
function sentTracks() {
  const me = new Set<MediaStreamTrack>();
  for (const pc of pcs) {
    if (pc.connectionState === "closed") {
      pcs.delete(pc);
      continue;
    }
    for (const s of pc.getSenders()) {
      // An encoding switched off sends nothing: that counts as muted too.
      const off = s.getParameters().encodings?.every((x) => x.active === false);
      if (s.track?.kind === "audio" && s.track.readyState === "live" && !off) me.add(s.track);
    }
  }
  return me;
}

let asking = false;
async function start() {
  if (rec || asking) throw new Error("Tab này đang ghi, hoặc đang chờ bấm Bắt đầu ghi.");
  if (!MediaRecorder.isTypeSupported(MIME))
    throw new Error("Chrome này chưa ghi được MP4 (cần Chrome 126 trở lên).");
  if (!pcs.size) throw new Error("Chưa thấy cuộc gọi: vào phòng Meet trước, rồi bấm Ghi lại.");
  asking = true;
  let tab: MediaStream;
  try {
    tab = await shareTab();
  } catch (e) {
    // The popup is closed by now (the click was in the page): say why here.
    const el = box(
      (e as Error).message,
      button("Đóng", false, () => el.remove()),
    );
    throw e;
  } finally {
    asking = false;
  }
  const ctx = new AudioContext();
  // A changed headset can suspend it, and a suspended context records silence.
  ctx.onstatechange = () => ctx.state !== "running" && ctx.state !== "closed" && void ctx.resume();
  void ctx.resume();
  const mix = ctx.createMediaStreamDestination();
  const meter = ctx.createAnalyser();
  meter.fftSize = 32768; // about 0.7 s: more than the time between two looks
  meter.connect(mix);
  ctx.createMediaStreamSource(new MediaStream(tab.getAudioTracks())).connect(meter);
  const meGain = ctx.createGain(); // the teacher's part: 0 while Meet's mic button says muted
  meGain.connect(meter);
  const wired = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  const samples = new Float32Array(meter.fftSize);
  let heard = Date.now();
  let silent = false;
  // Meet swaps tracks during the call (the teacher changes mic, mutes): follow them.
  const sync = () => {
    const me = sentTracks();
    for (const [t, node] of wired)
      if (!me.has(t)) {
        node.disconnect();
        wired.delete(t);
      }
    for (const t of me) {
      if (wired.has(t)) continue;
      const node = ctx.createMediaStreamSource(new MediaStream([t]));
      node.connect(meGain);
      wired.set(t, node);
    }
    meGain.gain.value = meetMicMuted() === true ? 0 : 1;

    meter.getFloatTimeDomainData(samples);
    if (ctx.state === "running" && samples.some((x) => Math.abs(x) > 0.003)) heard = Date.now();
    const now = Date.now() - heard > SILENT_AFTER;
    if (now !== silent) {
      silent = now;
      post({ type: "silent", on: silent });
    }
  };
  sync();
  const timer = setInterval(sync, 500);

  const recorder = new MediaRecorder(
    new MediaStream([...tab.getVideoTracks(), ...mix.stream.getAudioTracks()]),
    { mimeType: MIME, videoBitsPerSecond: 1_000_000, audioBitsPerSecond: 96_000 },
  );
  rec = recorder;
  recorder.ondataavailable = (e) => {
    if (e.data.size) post({ type: "chunk", data: e.data });
  };
  recorder.onstop = () => {
    clearInterval(timer);
    tab.getTracks().forEach((t) => t.stop());
    void ctx.close();
    rec = null;
    post({ type: "end" });
  };
  // The sharing ending (Chrome's "Stop sharing", the tab went elsewhere) stops and saves.
  tab.getVideoTracks()[0].onended = () => recorder.state === "recording" && recorder.stop();
  recorder.start(5000);
}
