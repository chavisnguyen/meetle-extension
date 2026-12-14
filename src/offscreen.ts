// Records the Meet tab (video + student's voice) mixed with the teacher's mic, chunk by chunk into IndexedDB. Recording
// needs no sign-in: when stopped, the recording is uploaded to Drive only if someone is signed in, else it is kept for
// the recordings page (download, or sign in and upload). Also finishes any recording a crash left behind.
import { putChunk, getChunks, dropChunks, putMeta, deleteMeta, allMeta } from "./lib/db";
import type { Config, Meta, ToOffscreen } from "./lib/types";
import { selectPlaybackDevice } from "./lib/playback";
import { uploadBlob } from "./lib/upload";

// MP4 (H.264 + AAC) plays everywhere; WebM is only what recordings made before v1.0.0 are (see `Meta.mime`).
const MIME = "video/mp4;codecs=avc1.64001F,mp4a.40.2";
const kind = (m: Meta) => m.mime ?? "video/webm";
const ext = (m: Meta) => (kind(m) === "video/mp4" ? "mp4" : "webm");
let rec: MediaRecorder | null = null;
let cfg: Config;
let starting = false;

const say = (text: string, recording?: boolean, since?: number) =>
  chrome.runtime.sendMessage({ type: "status", text, recording, since });
const bearer = async (fresh: boolean) =>
  cfg.token ??
  ((await chrome.runtime.sendMessage({ type: "token", fresh })) as { token?: string } | undefined)
    ?.token;
const signedIn = async () =>
  !!cfg.token || !!(await chrome.runtime.sendMessage({ type: "signedIn" }));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

chrome.runtime.onMessage.addListener((m: ToOffscreen) => {
  if (m.target !== "offscreen") return;
  if (m.type === "start" && !starting && !rec) {
    starting = true;
    void start(m)
      .catch((e) => say(`Lỗi: ${msg(e)}`, false))
      .finally(() => {
        starting = false;
      });
  }
  if (m.type === "stop" && rec && rec.state !== "inactive") rec.stop();
  if (m.type === "upload") {
    cfg = m.cfg;
    void uploadKept(m.sid);
  }
  if (m.type === "export") exportKept(m.sid).catch((e) => say(`Không tải về được: ${msg(e)}`));
  if (m.type === "recover")
    recover(m.cfg, m.upload ?? !!m.cfg.token).catch((e) => say(`Lỗi: ${msg(e)}`));
});

// Chrome's own constraint names for a tab's stream; they are not in the DOM typings.
const tabConstraints = (streamId: string, extra: object = {}) => ({
  mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId, ...extra },
});

/** A picture and a tone, for tests that cannot press the toolbar button tabCapture needs. */
function fakeTabStream(): MediaStream {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const g = canvas.getContext("2d")!;
  let n = 0;
  setInterval(() => {
    g.fillStyle = `hsl(${(n += 7) % 360} 70% 50%)`;
    g.fillRect(0, 0, 320, 180);
  }, 100);
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const out = ctx.createMediaStreamDestination();
  osc.connect(out);
  osc.start();
  return new MediaStream([
    ...canvas.captureStream(10).getVideoTracks(),
    ...out.stream.getAudioTracks(),
  ]);
}

async function start(m: Extract<ToOffscreen, { type: "start" }>) {
  cfg = m.cfg;
  if (!MediaRecorder.isTypeSupported(MIME))
    throw new Error("Chrome này chưa ghi được MP4 (cần Chrome 126 trở lên).");
  // Select the output before tab capture mutes Meet. Never briefly play on the default speaker.
  let tab = m.fake ? fakeTabStream() : undefined;
  const ctx = new AudioContext();
  let mic: MediaStream | null = null;
  const cleanup = () => {
    tab?.getTracks().forEach((t) => t.stop());
    mic?.getTracks().forEach((t) => t.stop());
    void ctx.close();
    rec = null;
  };
  try {
    if (!m.fake) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
      } catch {
        say("Không có quyền mic: chỉ ghi tiếng học sinh.");
      }
    }

    if (m.outputLabel) await selectPlaybackDevice(ctx, m.outputLabel);
    tab ??= await navigator.mediaDevices.getUserMedia({
      audio: tabConstraints(m.streamId),
      video: tabConstraints(m.streamId, { maxWidth: 1280, maxHeight: 720, maxFrameRate: 15 }),
    } as unknown as MediaStreamConstraints);

    // tabCapture mutes the tab for the teacher: play it back, and mix the teacher's own mic in (Meet never echoes it).
    const mix = ctx.createMediaStreamDestination();
    const tabAudio = ctx.createMediaStreamSource(new MediaStream(tab.getAudioTracks()));
    tabAudio.connect(mix);
    if (!m.fake) tabAudio.connect(ctx.destination);
    if (mic) ctx.createMediaStreamSource(mic).connect(mix);

    const out = new MediaStream([...tab.getVideoTracks(), ...mix.stream.getAudioTracks()]);
    const sid = `ses_${Date.now()}`;
    const meta: Meta = {
      sid,
      meetUrl: m.meetUrl,
      sessionId: m.sessionId,
      startedAt: Date.now(),
      state: "recording",
      mime: "video/mp4",
      label: m.label,
    };
    await putMeta(meta);

    const recorder = new MediaRecorder(out, {
      mimeType: MIME,
      videoBitsPerSecond: 1_000_000,
      audioBitsPerSecond: 96_000,
    });
    rec = recorder;
    let seq = 0;
    recorder.ondataavailable = (e) => {
      if (e.data.size) putChunk(sid, seq++, e.data);
    };
    recorder.onstop = async () => {
      cleanup();
      meta.endedAt = Date.now();
      await new Promise((r) => setTimeout(r, 300)); // let the last chunk reach the database
      meta.state = "ready";
      await putMeta(meta);
      if (await signedIn()) await uploadSafely(meta);
      else
        say(
          "Đã lưu bản ghi trong máy. Mở “Bản ghi trong máy” để tải về, hoặc đăng nhập để upload.",
          false,
        );
    };
    // The Meet tab closing or the call ending ends the video track: stop and save.
    tab.getVideoTracks()[0].onended = () => recorder.state !== "inactive" && recorder.stop();
    recorder.start(5000);
    say("Đang ghi…", true, meta.startedAt);
  } catch (error) {
    cleanup();
    throw error;
  }
}

const uploading = new Set<string>();

/** Upload and report; a failure leaves the recording kept, to retry from the recordings page or at the next startup. */
async function uploadSafely(meta: Meta) {
  if (uploading.has(meta.sid)) return;
  uploading.add(meta.sid);
  say("Đang upload lên Drive…", false);
  try {
    if (meta.error) {
      delete meta.error;
      await putMeta(meta);
    }
    await upload(meta);
  } catch (e) {
    // The recording stays; the reason is kept with it for the recordings page, and the retry is the teacher's button.
    meta.error = msg(e);
    await putMeta(meta);
    say(`Upload lỗi, bản ghi vẫn còn trong máy: ${msg(e)}`, false);
  } finally {
    uploading.delete(meta.sid);
  }
}

async function uploadKept(sid: string) {
  const meta = (await allMeta()).find((r) => r.sid === sid);
  if (meta && meta.state !== "uploaded") await uploadSafely(meta);
}

/** A file download: the blob URL goes to the background, the only place `chrome.downloads` exists. */
async function exportKept(sid: string) {
  const meta = (await allMeta()).find((r) => r.sid === sid);
  if (!meta) throw new Error("không thấy bản ghi");
  const blob = new Blob(await getChunks(sid), { type: kind(meta) });
  if (!blob.size) throw new Error("bản ghi rỗng");
  const d = new Date(meta.startedAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const filename = `meetle-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext(meta)}`;
  const url = URL.createObjectURL(blob);
  setTimeout(() => URL.revokeObjectURL(url), 30 * 60_000);
  const r = (await chrome.runtime.sendMessage({ type: "download", url, filename })) as
    | { error?: string }
    | undefined;
  if (r?.error) throw new Error(r.error);
  meta.saved = true;
  await putMeta(meta);
  say(`Đã tải về ${filename}`);
}

async function upload(meta: Meta) {
  const send = async (path: string, body: object, fresh: boolean) =>
    fetch(`${cfg.apiBase}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await bearer(fresh)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  // A token that is a minute from expiring is refused: ask for a fresh one once and try again.
  const call = async (path: string, body: object) => {
    const r = await send(path, body, false);
    return r.status === 401 ? send(path, body, true) : r;
  };
  if (!meta.drive) {
    const blob = new Blob(await getChunks(meta.sid), { type: kind(meta) });
    if (!blob.size) throw new Error("bản ghi rỗng");
    const r = await call("/extension/uploads", {
      meetUrl: meta.meetUrl,
      sessionId: meta.sessionId || "",
      startedAt: meta.startedAt,
      size: blob.size,
      mimeType: kind(meta),
    });
    if (!r.ok) throw new Error(`API trả ${r.status}`);
    const { sessionId, folderId, uploadUrl } = (await r.json()) as {
      sessionId: string;
      folderId: string;
      uploadUrl: string;
    };
    const file = await uploadBlob(uploadUrl, blob, (p) => say(`Upload ${Math.round(p * 100)}%`));
    // On Drive. Remember it before telling the API: if that call fails, the retry must not send the video again.
    meta.drive = { sessionId, folderId, fileId: file.id };
    await putMeta(meta);
  }
  const { sessionId, folderId, fileId } = meta.drive;
  if (sessionId) {
    // A meeting that is no class's has no lesson to complete: its file in "Other" is all there is.
    const ok = await call(`/extension/sessions/${sessionId}/complete`, {
      folderId,
      fileId,
      durationSeconds: Math.round(((meta.endedAt ?? Date.now()) - meta.startedAt) / 1000),
    });
    if (!ok.ok) throw new Error(`video đã lên Drive nhưng API trả ${ok.status}`);
  }
  // Everything is done: nothing is kept in the browser.
  await dropChunks(meta.sid);
  await deleteMeta(meta.sid);
  say("Đã upload lên Drive và xoá khỏi máy.");
}

async function recover(c: Config, doUpload: boolean) {
  cfg = c;
  if (rec && rec.state !== "inactive") return; // a recording is running: its chunks are not leftovers
  for (const meta of await allMeta()) {
    if (meta.state === "recording") {
      // The crash cut it short: the end is a guess from the chunks (5 s each) so the duration stays sane later.
      meta.endedAt ??= meta.startedAt + (await getChunks(meta.sid)).length * 5000;
      meta.state = "ready";
      await putMeta(meta);
    }
    if (doUpload && meta.state === "ready" && !meta.saved) await uploadSafely(meta);
  }
}
