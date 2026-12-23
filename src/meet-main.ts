// Runs in Meet's own page ("world": "MAIN"), before Meet's scripts, and records the lesson there:
// - the picture: the tab, captured video only, so Chrome never mutes the tab and nothing is played back
//   (a playback through the speakers is what students heard as echo);
// - the students: the audio Meet receives;
// - the teacher: the audio Meet sends, after Meet's own echo cancelling and silent while muted. The extension never
//   opens the microphone itself (as f3an/mova-flow-meet-recorder does).
// Talks to meet-relay.ts over window.postMessage: ← start {streamId} | stop; → started | error {message} | chunk {data} | end.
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

let rec: MediaRecorder | null = null;
const post = (m: object) => window.postMessage({ meetle: "page", ...m }, location.origin);

window.addEventListener(
  "message",
  (e: MessageEvent<{ meetle?: string; type?: string; streamId?: string }>) => {
    if (e.source !== window || e.data?.meetle !== "ext") return;
    if (e.data.type === "start")
      start(e.data.streamId ?? "").then(
        () => post({ type: "started" }),
        (err: unknown) =>
          post({ type: "error", message: err instanceof Error ? err.message : String(err) }),
      );
    if (e.data.type === "stop" && rec?.state === "recording") rec.stop();
  },
);

/** Audio tracks Meet receives (students) and sends (teacher), live right now. */
function callTracks() {
  const them = new Set<MediaStreamTrack>();
  const me = new Set<MediaStreamTrack>();
  for (const pc of pcs) {
    if (pc.connectionState === "closed") {
      pcs.delete(pc);
      continue;
    }
    for (const r of pc.getReceivers())
      if (r.track.kind === "audio" && r.track.readyState === "live") them.add(r.track);
    for (const s of pc.getSenders()) {
      // An encoding switched off sends nothing: that counts as muted too.
      const off = s.getParameters().encodings?.every((x) => x.active === false);
      if (s.track?.kind === "audio" && s.track.readyState === "live" && !off) me.add(s.track);
    }
  }
  return { them, me };
}

async function start(streamId: string) {
  if (rec) throw new Error("Tab này đang ghi rồi.");
  if (!MediaRecorder.isTypeSupported(MIME))
    throw new Error("Chrome này chưa ghi được MP4 (cần Chrome 126 trở lên).");
  if (!pcs.size) throw new Error("Chưa thấy cuộc gọi: vào phòng Meet trước, rồi bấm Ghi lại.");
  const video = await navigator.mediaDevices.getUserMedia({
    video: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
        maxWidth: 1280,
        maxHeight: 720,
        maxFrameRate: 15,
      },
    },
  } as unknown as MediaStreamConstraints);
  const ctx = new AudioContext();
  void ctx.resume();
  const mix = ctx.createMediaStreamDestination();
  const meGain = ctx.createGain(); // the teacher's part: 0 while Meet's mic button says muted
  meGain.connect(mix);
  const wired = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
  // Meet adds and swaps tracks during the call (someone joins, the teacher changes mic, mutes): follow them.
  const sync = () => {
    const { them, me } = callTracks();
    for (const [t, node] of wired)
      if (!them.has(t) && !me.has(t)) {
        node.disconnect();
        wired.delete(t);
      }
    for (const t of [...them, ...me]) {
      if (wired.has(t)) continue;
      const node = ctx.createMediaStreamSource(new MediaStream([t]));
      node.connect(me.has(t) ? meGain : mix);
      wired.set(t, node);
    }
    meGain.gain.value = meetMicMuted() === true ? 0 : 1;
  };
  sync();
  const timer = setInterval(sync, 500);

  const recorder = new MediaRecorder(
    new MediaStream([...video.getVideoTracks(), ...mix.stream.getAudioTracks()]),
    { mimeType: MIME, videoBitsPerSecond: 1_000_000, audioBitsPerSecond: 96_000 },
  );
  rec = recorder;
  recorder.ondataavailable = (e) => {
    if (e.data.size) post({ type: "chunk", data: e.data });
  };
  recorder.onstop = () => {
    clearInterval(timer);
    video.getTracks().forEach((t) => t.stop());
    void ctx.close();
    rec = null;
    post({ type: "end" });
  };
  // The tab capture ending (the call ended, the tab went elsewhere) stops and saves.
  video.getVideoTracks()[0].onended = () => recorder.state === "recording" && recorder.stop();
  recorder.start(5000);
}
