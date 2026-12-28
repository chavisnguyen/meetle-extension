// Keeps the recording the Meet tab makes (meet-main.ts records there, meet-relay.ts sends it here over a port), chunk
// by chunk into IndexedDB. Recording needs no sign-in: when it ends, the recording is uploaded only if
// someone is signed in, else it is kept for the recordings page (download, or sign in and upload). Also finishes any
// recording a crash left behind.
import { putChunk, getChunks, dropChunks, putMeta, deleteMeta, allMeta } from "./lib/db";
import type { Config, Meta, RecordInfo, ToOffscreen } from "./lib/types";
import { uploadBlob } from "./lib/upload";

// MP4 (H.264 + AAC) plays everywhere; WebM is only what recordings made before v1.0.0 are (see `Meta.mime`).
const MIME = "video/mp4;codecs=avc1.64001F,mp4a.40.2"; // the same as meet-main.ts
const kind = (m: Meta) => m.mime ?? "video/webm";
const ext = (m: Meta) => (kind(m) === "video/mp4" ? "mp4" : "webm");
/** The recording running now: how to ask its Meet tab to stop, and to change its video's title. */
let current: { stop: () => void; title: (text: string) => void } | null = null;
let cfg: Config;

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
  if (m.type === "fake" && !current) recordFake(m);
  if (m.type === "stop") current?.stop();
  if (m.type === "title") current?.title(m.title);
  if (m.type === "upload") {
    cfg = m.cfg;
    void uploadKept(m.sid);
  }
  if (m.type === "export") exportKept(m.sid).catch((e) => say(`Không tải về được: ${msg(e)}`));
  if (m.type === "recover")
    recover(m.cfg, m.upload ?? !!m.cfg.token).catch((e) => say(`Lỗi: ${msg(e)}`));
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "meetle-rec") return;
  let r: ReturnType<typeof begin> | undefined;
  port.onMessage.addListener((m: { type: string; data?: string; on?: boolean } & RecordInfo) => {
    if (m.type === "begin" && !r) {
      if (current) {
        port.postMessage({ type: "stop" }); // another tab is recording: one at a time
        return;
      }
      r = begin(m, () => port.postMessage({ type: "stop" }));
    }
    if (m.type === "chunk" && m.data)
      r?.add(new Blob([Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0))]));
    if (m.type === "silent" && r) void chrome.runtime.sendMessage({ type: "silent", on: !!m.on });
    if (m.type === "end") r?.finish();
  });
  // The Meet tab closed or reloaded: keep what arrived.
  port.onDisconnect.addListener(() => r?.finish());
});

/** A recording starts: its chunks are kept as they come, and when it ends it is uploaded or kept. */
function begin(info: RecordInfo, stop: () => void) {
  cfg = info.cfg;
  const meta: Meta = {
    sid: `ses_${Date.now()}`,
    meetUrl: info.meetUrl,
    sessionId: info.sessionId,
    startedAt: Date.now(),
    state: "recording",
    mime: "video/mp4",
    label: info.label,
    title: info.title,
  };
  let seq = 0;
  let saving: Promise<unknown> = putMeta(meta);
  const me = {
    stop,
    title: (text: string) => {
      meta.title = text;
      saving = saving.then(() => putMeta(meta));
    },
  };
  current = me;
  void say("Đang ghi…", true, meta.startedAt);
  return {
    add: (blob: Blob) => {
      saving = saving.then(() => putChunk(meta.sid, seq++, blob));
    },
    finish: () => {
      if (current !== me) return;
      current = null;
      meta.endedAt = Date.now();
      void saving.then(async () => {
        meta.state = "ready";
        await putMeta(meta);
        if (await signedIn()) await uploadSafely(meta);
        else
          await say(
            "Đã lưu bản ghi trong máy. Mở “Bản ghi trong máy” để tải về, hoặc đăng nhập để upload.",
            false,
          );
      });
    },
  };
}

/** Tests only: a picture and a tone recorded here, for tests without a Meet call. */
function recordFake(info: RecordInfo) {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 180;
  const g = canvas.getContext("2d")!;
  let n = 0;
  const timer = setInterval(() => {
    g.fillStyle = `hsl(${(n += 7) % 360} 70% 50%)`;
    g.fillRect(0, 0, 320, 180);
  }, 100);
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const out = ctx.createMediaStreamDestination();
  osc.connect(out);
  osc.start();
  const recorder = new MediaRecorder(
    new MediaStream([...canvas.captureStream(10).getVideoTracks(), ...out.stream.getAudioTracks()]),
    { mimeType: MIME },
  );
  const r = begin(info, () => recorder.state === "recording" && recorder.stop());
  recorder.ondataavailable = (e) => e.data.size && r.add(e.data);
  recorder.onstop = () => {
    clearInterval(timer);
    void ctx.close();
    r.finish();
  };
  recorder.start(5000);
}

const uploading = new Set<string>();

/** Upload and report; a failure leaves the recording kept, to retry from the recordings page or at the next startup. */
async function uploadSafely(meta: Meta) {
  if (uploading.has(meta.sid)) return;
  uploading.add(meta.sid);
  say("Đang upload…", false);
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
      title: meta.title?.trim() || undefined, // left out when empty: the API names the video then
    });
    if (!r.ok) throw new Error(`API trả ${r.status}`);
    const { sessionId, folderId, uploadUrl } = (await r.json()) as {
      sessionId: string;
      folderId: string;
      uploadUrl: string;
    };
    const file = await uploadBlob(uploadUrl, blob, (p) => say(`Upload ${Math.round(p * 100)}%`));
    // Uploaded. Remember it before telling the API: if that call fails, the retry must not send the video again.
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
    if (!ok.ok) throw new Error(`video đã upload nhưng API trả ${ok.status}`);
  }
  // Everything is done: nothing is kept in the browser.
  await dropChunks(meta.sid);
  await deleteMeta(meta.sid);
  say("Đã upload và xoá khỏi máy.");
}

async function recover(c: Config, doUpload: boolean) {
  cfg = c;
  if (current) return; // a recording is running: its chunks are not leftovers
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
