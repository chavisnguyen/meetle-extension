import { meetOutputLabel, OUTPUT_ERROR } from "./lib/playback";
import { allMeta } from "./lib/db";
import { DEFAULT_API, type Config, type ToBackground, type ToOffscreen } from "./lib/types";

const OFFSCREEN = "offscreen.html";
const config = async (): Promise<Config> => ({
  apiBase: ((await chrome.storage.local.get({ apiBase: DEFAULT_API })) as Config).apiBase,
});
const toOffscreen = (m: ToOffscreen) => chrome.runtime.sendMessage(m);

/**
 * The teacher's token from the API. Signing in sends the browser through Google and back to the API's own callback,
 * which answers with the token in the #fragment. `fresh` drops the stored one first (the API refused it).
 */
const hasToken = async () =>
  !!((await chrome.storage.local.get("token")) as { token?: string }).token;

async function googleToken(interactive: boolean, fresh = false) {
  if (fresh) await chrome.storage.local.remove("token");
  const stored = ((await chrome.storage.local.get("token")) as { token?: string }).token;
  if (stored || !interactive) return stored;
  const back = chrome.identity.getRedirectURL("cb");
  const url = await chrome.identity.launchWebAuthFlow({
    interactive: true,
    url: `${(await config()).apiBase}/extension/login?redirect=${encodeURIComponent(back)}`,
  });
  const done = new URL(url ?? back);
  const token = new URLSearchParams(done.hash.slice(1)).get("token");
  if (!token)
    throw new Error(
      done.searchParams.get("error") === "not_a_teacher"
        ? "Email này chưa có trong danh sách giáo viên đang dạy."
        : "Đăng nhập Google không thành công.",
    );
  await chrome.storage.local.set({ token });
  return token;
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN,
    reasons: [chrome.offscreen.Reason.USER_MEDIA],
    justification: "Record the Meet tab",
  });
}

async function startRecording(m: Extract<ToBackground, { type: "start" }>) {
  // Recording needs no sign-in: it is the upload that does (see offscreen.ts).
  const mic = await navigator.permissions.query({ name: "microphone" as PermissionName });
  if (mic.state !== "granted") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("mic.html") });
    return { error: "Cho phép mic ở tab vừa mở, rồi bấm Ghi lại." };
  }
  const [output] = await chrome.scripting.executeScript({
    target: { tabId: m.tab.id },
    func: meetOutputLabel,
  });
  if (output?.result === undefined || output.result === "") return { error: OUTPUT_ERROR };
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: m.tab.id });
  await ensureOffscreen();
  await toOffscreen({
    target: "offscreen",
    type: "start",
    streamId,
    outputLabel: output.result ?? undefined,
    meetUrl: m.tab.url,
    sessionId: m.sessionId,
    label: m.label,
    cfg: await config(),
  });
  return { ok: true };
}

chrome.runtime.onMessage.addListener((m: ToBackground | ToOffscreen, _sender, reply) => {
  if ("target" in m) return false; // meant for the offscreen page
  if (m.type === "start") {
    startRecording(m).then(reply, (e: Error) => reply({ error: e.message }));
    return true; // async reply
  }
  if (m.type === "token") {
    googleToken(true, m.fresh).then(
      (token) => reply({ token }),
      (e: Error) => {
        // The sign-in window closes the popup, so nobody is listening for the reply: keep the reason for the next open.
        void chrome.storage.session.set({ loginError: e.message });
        reply({ token: undefined, error: e.message });
      },
    );
    return true;
  }
  if (m.type === "signedIn") {
    void hasToken().then(reply);
    return true;
  }
  if (m.type === "upload" || m.type === "export") {
    // The upload signs in on its own when the token is gone, so nothing is checked here.
    (async () => {
      await ensureOffscreen();
      if (m.type === "upload")
        await toOffscreen({ target: "offscreen", type: "upload", sid: m.sid, cfg: await config() });
      else await toOffscreen({ target: "offscreen", type: "export", sid: m.sid });
    })().then(
      () => reply({ ok: true }),
      (e: Error) => reply({ error: e.message }),
    );
    return true;
  }
  if (m.type === "download") {
    chrome.downloads.download({ url: m.url, filename: m.filename }).then(
      () => reply({ ok: true }),
      (e: Error) => {
        void chrome.storage.session.set({ status: `Không tải về được: ${e.message}` });
        reply({ error: e.message });
      },
    );
    return true;
  }
  if (m.type === "stop") void toOffscreen({ target: "offscreen", type: "stop" });
  if (m.type === "status") {
    // `since` only comes with "Đang ghi…": a status sent while recording keeps the clock it already has.
    void chrome.storage.session.set({
      status: m.text,
      recording: m.recording,
      ...(m.since ? { since: m.since } : {}),
    });
    if (m.recording !== undefined) {
      // A mark on the toolbar icon: the teacher sees the recording runs without opening the popup.
      void chrome.action.setBadgeText({ text: m.recording ? "REC" : "" });
      void chrome.action.setBadgeBackgroundColor({ color: "#b42318" });
    }
  }
  return false;
});

// A crash or a closed browser leaves chunks behind: finish them when Chrome starts again, and upload them when
// someone is signed in. Quietly: no sign-in window pops up at startup, so a leftover without a cached sign-in
// waits in the popup's list for the teacher to download or upload it.
chrome.runtime.onStartup.addListener(async () => {
  const upload = await hasToken();
  const left = (await allMeta()).filter(
    (r) => r.state === "recording" || (upload && r.state === "ready" && !r.saved),
  );
  if (!left.length) return;
  await ensureOffscreen();
  await toOffscreen({ target: "offscreen", type: "recover", cfg: await config(), upload });
});
