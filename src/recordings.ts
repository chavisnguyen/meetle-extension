// The page that manages the recordings kept in the browser: everything the popup is too small to show.
import { signIn, storedToken, tokenEmail } from "./lib/account";
import { allMeta, deleteMeta, dropChunks, getChunks, setTopic } from "./lib/db";
import { formatBytes, formatClock } from "./lib/format";
import type { Meta, ToBackground } from "./lib/types";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let signedIn = false;
let live: { since?: number; recording: boolean } = { recording: false };
let previewUrl: string | undefined;
const liveCells: HTMLElement[] = []; // the duration cell of the recording that is running, redrawn every second

const kind = (m: Meta) => m.mime ?? "video/webm"; // recordings made before v1.0.0 are WebM
const when = (t: number) => new Date(t).toLocaleString("vi-VN");
const meetCode = (url: string) => {
  try {
    return new URL(url).pathname.replace(/^\//, "");
  } catch {
    return url;
  }
};
const cell = (text: string, cls = "") => {
  const td = document.createElement("td");
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
};

async function account() {
  const token = await storedToken();
  signedIn = !!token;
  $("who").hidden = !signedIn;
  $("signin").hidden = signedIn;
  if (token) $("email").textContent = tokenEmail(token);
}

async function status() {
  const s = (await chrome.storage.session.get(["status", "recording", "since"])) as {
    status?: string;
    recording?: boolean;
    since?: number;
  };
  live = { recording: !!s.recording, since: s.since };
  $("st").classList.toggle("rec", live.recording);
  $("st").textContent = live.recording
    ? `● Đang ghi ${formatClock(Date.now() - (s.since ?? Date.now()))}`
    : (s.status ?? "");
}

const send = async (m: ToBackground) => {
  const r = (await chrome.runtime.sendMessage(m)) as { error?: string } | undefined;
  if (r?.error) $("st").textContent = r.error;
};

function stateText(m: Meta, isLive: boolean): HTMLElement {
  const td = document.createElement("td");
  if (isLive) {
    td.className = "rec";
    td.textContent = "● Đang ghi";
  } else if (m.error) {
    td.className = "err";
    td.textContent = `Upload lỗi: ${m.error}`;
  } else if (m.drive) td.textContent = "Đã upload, chưa báo cho hệ thống (bấm Upload để hoàn tất)";
  else if (m.state === "recording") td.textContent = "Dở dang (Chrome tắt giữa chừng)";
  else td.textContent = m.saved ? "Đã tải về, chưa upload" : "Chờ upload";
  return td;
}

/** The lesson, and (until its video is uploaded) what it was about: that becomes part of the video's title. */
function lessonCell(m: Meta, isLive: boolean): HTMLElement {
  const td = cell(m.label || (m.sessionId ? m.sessionId : "—"));
  if (!m.label || m.drive || isLive) return td; // the popup is where a running recording's topic is written
  const input = document.createElement("input");
  input.className = "topic";
  input.maxLength = 60;
  input.placeholder = "Nội dung buổi học";
  input.setAttribute("aria-label", "Nội dung buổi học");
  input.value = m.topic ?? "";
  input.oninput = () => void setTopic(m.sid, input.value);
  td.append(input);
  return td;
}

async function render() {
  if (document.activeElement?.classList.contains("topic")) return; // someone is typing in the table
  const every = await allMeta();
  // Rows an older version left for recordings already uploaded: nothing to show or keep.
  for (const m of every.filter((r) => r.state === "uploaded")) await deleteMeta(m.sid);
  const metas = every
    .filter((m) => m.state !== "uploaded")
    .sort((a, b) => b.startedAt - a.startedAt);
  // While recording, the newest unfinished one is the running recording, not a leftover.
  const running = live.recording
    ? metas.filter((m) => m.state === "recording").sort((a, b) => b.startedAt - a.startedAt)[0]
    : undefined;

  liveCells.length = 0;
  const rows: HTMLElement[] = [];
  for (const m of metas) {
    const isLive = m === running;
    const tr = document.createElement("tr");
    const size = (await getChunks(m.sid)).reduce((n, b) => n + b.size, 0);
    const dur = cell(m.endedAt ? formatClock(m.endedAt - m.startedAt) : "", "num");
    if (isLive) {
      liveCells.push(dur);
      dur.dataset.since = String(m.startedAt);
      dur.textContent = formatClock(Date.now() - m.startedAt);
    }
    tr.append(
      cell(when(m.startedAt), "num"),
      dur,
      cell(size ? formatBytes(size) : "—", "num"),
      lessonCell(m, isLive),
      cell(meetCode(m.meetUrl)),
      stateText(m, isLive),
    );
    const acts = document.createElement("td");
    acts.className = "acts";
    if (!isLive) {
      const btn = (label: string, run: () => Promise<unknown>, cls = "") => {
        const b = document.createElement("button");
        b.textContent = label;
        if (cls) b.className = cls;
        b.onclick = async () => {
          b.disabled = true;
          await run();
          await refresh();
        };
        acts.append(b);
      };
      btn("Xem", () => preview(m));
      btn("Tải về", () => send({ type: "export", sid: m.sid }));
      btn(
        signedIn ? "Upload" : "Đăng nhập để upload",
        async () => {
          if (!signedIn) {
            const error = await signIn();
            if (error) return void ($("st").textContent = error);
            await account();
          }
          await send({ type: "upload", sid: m.sid });
        },
        "primary",
      );
      btn(
        "Xoá",
        async () => {
          const warn = m.drive
            ? "Video đã upload. Xoá bản trong máy?"
            : "Xoá bản ghi này khỏi trình duyệt? Không khôi phục được.";
          if (!confirm(warn)) return;
          await dropChunks(m.sid);
          await deleteMeta(m.sid);
        },
        "danger",
      );
    }
    tr.append(acts);
    rows.push(tr);
  }
  $("rows").replaceChildren(...rows);
  $("empty").hidden = metas.length > 0;
  $("rows").closest("table")!.hidden = metas.length === 0;
}

async function preview(m: Meta) {
  const blob = new Blob(await getChunks(m.sid), { type: kind(m) });
  if (!blob.size) return void ($("st").textContent = "Bản ghi rỗng.");
  closePreview();
  previewUrl = URL.createObjectURL(blob);
  $<HTMLVideoElement>("player").src = previewUrl;
  $("ptitle").textContent = `${when(m.startedAt)}${m.label ? ` · ${m.label}` : ""}`;
  $("preview").hidden = false;
  $("preview").scrollIntoView({ behavior: "smooth", block: "start" });
}
function closePreview() {
  const v = $<HTMLVideoElement>("player");
  v.pause();
  v.removeAttribute("src");
  v.load();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = undefined;
  $("preview").hidden = true;
}
$("pclose").onclick = closePreview;

async function usage() {
  const e = await navigator.storage?.estimate?.();
  $("usage").textContent = e?.usage
    ? `Trình duyệt đang dùng ${formatBytes(e.usage)} cho extension (tối đa khoảng ${formatBytes(e.quota ?? 0)}).`
    : "";
}

async function refresh() {
  await status();
  await render();
  await usage();
}

$("out").onclick = async (e) => {
  e.preventDefault();
  await chrome.storage.local.remove("token");
  await account();
  await refresh();
};
$("signin").onclick = async () => {
  const error = await signIn();
  if (error) $("st").textContent = error;
  await account();
  await refresh();
};

// The status text changes when something happens (a recording starts or ends, an upload moves on): redraw then.
chrome.storage.onChanged.addListener(() => void refresh());
// The clock of a running recording moves every second without touching the database.
setInterval(() => {
  if (!live.recording || !live.since) return;
  $("st").textContent = `● Đang ghi ${formatClock(Date.now() - live.since)}`;
  for (const td of liveCells) td.textContent = formatClock(Date.now() - Number(td.dataset.since));
}, 1000);
document.addEventListener("visibilitychange", () => !document.hidden && void refresh());

void account().then(refresh);
