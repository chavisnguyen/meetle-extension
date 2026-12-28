import { signIn, storedToken, tokenEmail } from "./lib/account";
import { allMeta } from "./lib/db";
import { formatClock } from "./lib/format";
import { DEFAULT_API, type Config, type ToBackground, type ToOffscreen } from "./lib/types";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const MEET = "https://meet.google.com/";
const RECORDINGS = () => chrome.runtime.getURL("recordings.html");

interface Lessons {
  className: string;
  other?: boolean; // the Meet is no class's: it is recorded into the "Other" folder
  suggestedId: string;
  /** `videoTitle` is the start of the video's title, "A1 K5 - Buổi 07"; an older API does not send it. */
  sessions: { id: string; title: string; scheduledAt: string; videoTitle?: string }[];
}

// The popup only starts and stops a recording; the recordings kept in the browser are managed on their own page.
let ready = false; // this Meet is known (or the lookup was skipped): the record button may show
let signedIn = false;
let className = "";
let running = false;
let prefill = ""; // what the title box was filled with for the chosen lesson
let clock: ReturnType<typeof setInterval> | undefined;

const show = async () => {
  const s = (await chrome.storage.session.get(["status", "recording", "since", "silent"])) as {
    status?: string;
    recording?: boolean;
    since?: number;
    silent?: boolean;
  };
  clearInterval(clock);
  if (s.recording && s.since) {
    const since = s.since;
    const tick = () =>
      ($("st").textContent =
        `● Đang ghi ${formatClock(Date.now() - since)}` +
        (s.silent ? " · Bản ghi đang KHÔNG có tiếng! Dừng rồi ghi lại." : ""));
    tick();
    clock = setInterval(tick, 1000);
  } else $("st").textContent = s.status ?? "";
  $("st").classList.toggle("rec", !!s.recording);
  $("go").hidden = !ready || !!s.recording;
  $("stop").hidden = !s.recording;
  $("stop").textContent = signedIn ? "Dừng & upload" : "Dừng & lưu";
  const kept = (await allMeta()).filter((m) => m.state !== "uploaded");
  $("count").textContent = String(kept.length);
  // Only a class's recording goes to YouTube, so only that has a title. It can still be written, or put right,
  // while recording: stopping uploads at once.
  const title = $<HTMLInputElement>("title");
  const now = s.recording
    ? kept.filter((m) => m.state === "recording").sort((a, b) => b.startedAt - a.startedAt)[0]
    : undefined;
  $("titlebox").hidden = s.recording ? !now?.label : !className;
  if (now && !running) title.value = now.title ?? "";
  if (!s.recording && running) title.value = prefill; // the next recording has its own title
  running = !!s.recording && (running || !!now);
};
chrome.storage.onChanged.addListener(show);

const stored = () => chrome.storage.local.get({ apiBase: DEFAULT_API }) as Promise<Config>;
const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
const note = (text: string, warn = false) => {
  $("cls").className = warn ? "warn" : "";
  $("cls").textContent = text;
};

/** Fills in the start of the title for the chosen lesson, and keeps what the teacher already wrote after it. */
function fillTitle(videoTitle = "") {
  const next = videoTitle && `${videoTitle} - `;
  const title = $<HTMLInputElement>("title");
  if (!running && title.value.startsWith(prefill))
    title.value = next + title.value.slice(prefill.length);
  prefill = next;
}

// Ask the server which lesson this Meet is: its guess is pre-selected, the teacher only changes it when it is wrong.
async function loadLessons() {
  ready = false;
  className = "";
  $("ses").hidden = true;
  await show(); // knows if a recording is running: its title must not be filled in anew
  const tab = await activeTab();
  if (!tab.url?.startsWith(MEET)) {
    note("Mở tab Google Meet của buổi học, rồi bấm lại biểu tượng extension.");
    return;
  }
  if (!signedIn) {
    // No sign-in: the recorder still works, the recording just stays in the browser until it is downloaded or uploaded.
    note("Chưa đăng nhập: bản ghi lưu trong trình duyệt.");
    ready = true;
    void show();
    return;
  }
  note("Đang tìm lớp…");
  try {
    const url = `${(await stored()).apiBase}/extension/sessions?meetUrl=${encodeURIComponent(tab.url)}`;
    const ask = async (fresh: boolean) => {
      const { token, error } = (await chrome.runtime.sendMessage({ type: "token", fresh })) as {
        token?: string;
        error?: string;
      };
      if (!token) throw new Error(error ?? "Chưa đăng nhập.");
      return fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    };
    let r = await ask(false);
    if (r.status === 401) r = await ask(true); // the token expired or was revoked: sign in again once
    if (r.status === 401 || r.status === 403) {
      note(
        "Email này chưa có trong danh sách giáo viên đang dạy: vẫn ghi và tải về được, nhưng không upload.",
        true,
      );
      ready = true;
      void show();
      return;
    }
    if (!r.ok) throw new Error(String(r.status));
    const d = (await r.json()) as Lessons;
    if (d.other) {
      note(
        "Meet này không thuộc lớp nào trong hệ thống. Bản ghi sẽ vào thư mục “Other” trên Drive.",
        true,
      );
      ready = true;
      void show();
      return;
    }
    className = d.className;
    note(d.className);
    const list = $<HTMLSelectElement>("ses");
    list.innerHTML = '<option value="">Tự chọn theo giờ</option>';
    for (const s of d.sessions) {
      const o = new Option(`${s.title} · ${new Date(s.scheduledAt).toLocaleString("vi-VN")}`, s.id);
      o.selected = s.id === d.suggestedId;
      list.append(o);
    }
    const fill = () => fillTitle(d.sessions.find((s) => s.id === list.value)?.videoTitle);
    list.onchange = fill;
    fill();
    list.hidden = false;
    ready = true;
    void show();
  } catch (e) {
    // The API being down must not stop a recording: the lesson is matched when the recording is uploaded.
    note(`Không kết nối được máy chủ (${(e as Error).message}). Vẫn ghi được, upload sau.`, true);
    ready = true;
    void show();
  }
}

// The recorder is always there; signing in only adds the lesson list and the upload.
async function init() {
  const token = await storedToken();
  signedIn = !!token;
  $("login").hidden = signedIn;
  $("who").hidden = !signedIn;
  if (token) $("email").textContent = tokenEmail(token);
  else {
    const { loginError } = (await chrome.storage.session.get("loginError")) as {
      loginError?: string;
    };
    $("lerr").textContent = loginError ?? "";
    await chrome.storage.session.remove("loginError");
  }
  await loadLessons(); // also redraws the buttons
}

$("out").onclick = async (e) => {
  e.preventDefault();
  await chrome.storage.local.remove("token");
  await init();
};
$("signin").onclick = async () => {
  const error = await signIn();
  if (error) $("lerr").textContent = error;
  else await init();
};
$("manage").onclick = async () => {
  const [open] = await chrome.tabs.query({ url: RECORDINGS() });
  if (open?.id !== undefined) {
    await chrome.tabs.update(open.id, { active: true });
    if (open.windowId !== undefined) await chrome.windows.update(open.windowId, { focused: true });
  } else await chrome.tabs.create({ url: RECORDINGS() });
  window.close();
};
$("ver").textContent = `Meetle Recorder v${chrome.runtime.getManifest().version}`;
void init();

$("go").onclick = async () => {
  const tab = await activeTab();
  if (!tab.url?.startsWith(MEET) || tab.id === undefined) {
    $("st").textContent = "Mở tab Google Meet trước.";
    return;
  }
  const list = $<HTMLSelectElement>("ses");
  const lesson = list.value ? list.selectedOptions[0].text : "";
  const m: ToBackground = {
    type: "start",
    sessionId: list.value,
    label: [className, lesson].filter(Boolean).join(" · ") || undefined,
    title: className ? $<HTMLInputElement>("title").value : undefined,
    tab: { id: tab.id, url: tab.url },
  };
  $("st").textContent = "Bấm “Bắt đầu ghi” trong tab Meet.";
  // No quick refusal: the Meet page is asking now, and an open popup would cover its box.
  const away = setTimeout(() => window.close(), 1200);
  const r = (await chrome.runtime.sendMessage(m)) as { error?: string } | undefined;
  clearTimeout(away);
  if (r?.error) $("st").textContent = r.error;
};
$("title").oninput = () => {
  if (!running) return; // it goes along when the recording starts
  const title = $<HTMLInputElement>("title").value;
  void chrome.runtime.sendMessage({
    target: "offscreen",
    type: "title",
    title,
  } satisfies ToOffscreen);
};
$("stop").onclick = () => chrome.runtime.sendMessage({ type: "stop" } satisfies ToBackground);
