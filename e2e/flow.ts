// End to end, no Google: the built extension runs in a real Chromium against a fake API and a fake Drive on this machine.
// Covers what a unit test cannot: MediaRecorder -> IndexedDB -> the API's calls -> the Drive resumable PUTs, and the
// recovery of a recording a crash left behind. NOT covered: tabCapture (it needs a toolbar click) and real Meet.
//   pnpm e2e        (builds first; needs `playwright install chromium` once)
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { chromium, type BrowserContext, type Page } from "playwright";

const TOKEN = "tok:teacher@example.com"; // what the fake API accepts as a signed-in active teacher
const MEET = "https://meet.google.com/abc-defg-hij";

// --- the fake API + Drive -----------------------------------------------------------------------------------------
let base = "";
const drive = { bytes: 0, head: Buffer.alloc(0) as Buffer, done: false, starts: 0 };
let title: unknown; // the title the last upload asked for
let folder = "folder12345"; // the API's answer for Drive; "youtube-video" when it sends the video to YouTube
let cut = false; // the next piece loses its connection half way
let failComplete = false; // the API answers 500 to "complete" while set
const completed: { path: string; body: Record<string, unknown> }[] = [];
const resetRun = () => {
  drive.bytes = 0;
  drive.head = Buffer.alloc(0) as Buffer;
  drive.done = false;
  drive.starts = 0;
  title = undefined;
  folder = "folder12345";
  cut = false;
  failComplete = false;
  completed.length = 0;
};

const read = (req: IncomingMessage) =>
  new Promise<Buffer>((res) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => res(Buffer.concat(parts)));
  });

const server = createServer(async (req, res) => {
  const body = await read(req);
  const send = (status: number, json: unknown = {}, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...headers });
    res.end(JSON.stringify(json));
  };
  const path = req.url ?? "";
  if (path.startsWith("/drive/")) {
    // the pre-authorised upload URL: no password on it, like Drive's
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(String(req.headers["content-range"]));
    if (!m) return send(308);
    if (cut) {
      cut = false;
      return void req.socket.destroy();
    }
    if (Number(m[1]) === 0) {
      drive.head = body.subarray(0, 8);
      drive.starts++;
    }
    drive.bytes += body.length;
    if (Number(m[2]) + 1 === Number(m[3])) {
      drive.done = true;
      return send(200, { id: "file123456" });
    }
    return send(308, {}, { Range: `bytes=0-${m[2]}` });
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "unauthorized" });
  if (path.startsWith("/extension/sessions?")) {
    const lesson = (n: number) => ({
      id: `ses_${n}`,
      title: `Buổi ${n}`,
      scheduledAt: "2026-12-29T12:00:00Z",
      videoTitle: `A1 K5 - Buổi 0${n}`,
    });
    return send(200, {
      className: "A1 K5",
      suggestedId: "ses_7",
      sessions: [lesson(7), lesson(8)],
    });
  }
  if (path === "/extension/uploads") {
    const sent = JSON.parse(body.toString()) as Record<string, unknown>;
    assert.equal(sent.meetUrl, MEET);
    assert.equal(sent.mimeType, "video/mp4");
    assert.equal(sent.sessionId, "ses_picked");
    assert.ok(Number(sent.size) > 0);
    title = sent.title;
    return send(200, {
      sessionId: "ses_picked",
      folderId: folder,
      uploadUrl: `${base}/drive/up`,
    });
  }
  if (path === "/extension/sessions/ses_picked/complete") {
    if (failComplete) return send(500, { error: "boom" });
    completed.push({ path, body: JSON.parse(body.toString()) as Record<string, unknown> });
    return send(200, { status: "completed" });
  }
  send(404);
});

// --- driving the extension ----------------------------------------------------------------------------------------
async function launch() {
  const dist = new URL("../dist", import.meta.url).pathname;
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      `--disable-extensions-except=${dist}`,
      `--load-extension=${dist}`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  return { context, id: new URL(worker.url()).host };
}

/** The extension's own recording page, which is what the background's offscreen document is. */
const startRecording = async (context: BrowserContext, id: string, token?: string) => {
  const offscreen = await context.newPage();
  await offscreen.goto(`chrome-extension://${id}/offscreen.html`);
  const popup = await context.newPage(); // any extension page can message the offscreen one
  await popup.goto(`chrome-extension://${id}/popup.html`);
  await popup.evaluate(
    ([apiBase, token, meetUrl]) =>
      chrome.runtime.sendMessage({
        target: "offscreen",
        type: "fake",
        meetUrl,
        sessionId: "ses_picked",
        label: "IELTS K1 · Buổi 3",
        title: "IELTS K1 - Buổi 03 - ",
        cfg: { apiBase, token },
      }),
    [base, token, MEET],
  );
  return { offscreen, popup };
};

const until = async (what: string, ok: () => boolean, ms = 30_000) => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
};

const checkUploaded = () => {
  assert.ok(drive.done, "Drive got the last piece");
  assert.ok(drive.bytes > 5_000, `a real recording reached Drive (${drive.bytes} bytes)`);
  assert.equal(drive.head.toString("latin1", 4, 8), "ftyp", "it is an MP4 file (ftyp box)");
  assert.equal(completed.length, 1, "the API was told once");
  assert.equal(completed[0].body.fileId, "file123456");
  assert.equal(completed[0].body.folderId, folder);
  assert.ok(Number(completed[0].body.durationSeconds) >= 5, "duration comes from the recording");
};

async function main() {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(server.address() as { port: number }).port}`;

  // 1. record, stop, upload
  let { context, id } = await launch();
  folder = "youtube-video"; // this one goes to YouTube, with a connection that drops and a title finished on the way
  cut = true;
  let { popup } = await startRecording(context, id, TOKEN);
  await popup.waitForSelector("#titlebox:not([hidden])");
  assert.equal(
    await popup.inputValue("#title"),
    "IELTS K1 - Buổi 03 - ",
    "the popup shows the running title",
  );
  await popup.fill("#title", "IELTS K1 - Buổi 04 - Unit 3");
  await new Promise((r) => setTimeout(r, 12_000)); // more than two 5 s chunks
  await popup.evaluate(() => chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }));
  await until("upload after Stop", () => completed.length > 0);
  checkUploaded();
  assert.equal(
    title,
    "IELTS K1 - Buổi 04 - Unit 3",
    "the title as last written goes with the video",
  );
  assert.equal(cut, false, "the connection was dropped once, and the upload went on");
  console.log("ok  record -> stop -> upload", `(${drive.bytes} bytes)`);
  await context.close();

  // 2. crash: the recording page vanishes without Stop; on the next start the leftover must upload by itself
  resetRun();
  const dir = (await import("node:fs")).mkdtempSync(
    (await import("node:os")).tmpdir() + "/meetle-e2e-",
  );
  const dist = new URL("../dist", import.meta.url).pathname;
  const args = [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    "--autoplay-policy=no-user-gesture-required",
  ];
  const open = () =>
    chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, args });
  context = await open();
  id = new URL((context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))).url())
    .host;
  ({ popup } = await startRecording(context, id, TOKEN));
  // MP4 chunks reach IndexedDB one slice late (the first 5 s one is only the header), so wait past the second.
  await new Promise((r) => setTimeout(r, 13_000));
  await context.close(); // like a crash: no Stop, the state stays "recording" in IndexedDB
  assert.equal(drive.done, false, "nothing was uploaded before the crash");

  context = await open();
  id = new URL((context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"))).url())
    .host;
  await context.newPage().then((p) => p.goto(`chrome-extension://${id}/offscreen.html`));
  const again = await context.newPage();
  await again.goto(`chrome-extension://${id}/popup.html`);
  await again.evaluate(
    ([apiBase, token]) =>
      chrome.runtime.sendMessage({
        target: "offscreen",
        type: "recover",
        cfg: { apiBase, token },
        upload: true,
      }),
    [base, TOKEN],
  );
  await until("recovery upload", () => completed.length > 0);
  checkUploaded();
  console.log("ok  crash -> reopen -> the leftover uploads by itself", `(${drive.bytes} bytes)`);
  await context.close();

  // 3. nobody signed in: recording works, Stop uploads nothing, the recording stays and can be downloaded, then uploaded
  resetRun();
  ({ context, id } = await launch());
  let offscreen: Page;
  ({ offscreen, popup } = await startRecording(context, id));
  await new Promise((r) => setTimeout(r, 8_000));
  await popup.evaluate(() => chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }));
  const kept = () =>
    popup.evaluate(
      () =>
        new Promise<{ sid: string; state: string; saved?: boolean }[]>((res) => {
          const open = indexedDB.open("meetle", 1);
          open.onsuccess = () => {
            const q = open.result.transaction("meta").objectStore("meta").getAll();
            q.onsuccess = () => res(q.result);
          };
        }),
    );
  let metas = await kept();
  for (let i = 0; i < 50 && metas[0]?.state !== "ready"; i++) {
    await new Promise((r) => setTimeout(r, 200));
    metas = await kept();
  }
  assert.equal(metas.length, 1);
  assert.equal(metas[0].state, "ready", "stopped and kept, not uploaded");
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${id}/recordings.html`);
  await manager.waitForSelector("#rows tr");
  const row = (await manager.locator("#rows tr").first().innerText()).replace(/\s+/g, " ");
  assert.match(row, /Chờ upload/, "the recordings page lists it as waiting");
  assert.match(row, /\d+(,\d)? (KB|MB)/, "with its size");
  assert.match(row, /abc-defg-hij/, "and its Meet");
  await manager.fill("#rows input.title", "Unit 5");
  await manager.reload();
  await manager.waitForSelector("#rows input.title");
  assert.equal(await manager.inputValue("#rows input.title"), "Unit 5", "the title is kept");
  if (process.env.SHOTS) await manager.screenshot({ path: `${process.env.SHOTS}/recordings.png` });
  await manager.close();
  await new Promise((r) => setTimeout(r, 1_500));
  assert.equal(drive.done, false, "nothing reached Drive without a sign-in");
  assert.equal(completed.length, 0, "the API was not called");

  // From here the background makes its own offscreen document, as it does for a real popup click.
  await offscreen.close();
  await popup.evaluate((sid) => chrome.runtime.sendMessage({ type: "export", sid }), metas[0].sid);
  let file: { state: string; filename: string; fileSize: number } | undefined;
  for (let i = 0; i < 75 && file?.state !== "complete"; i++) {
    await new Promise((r) => setTimeout(r, 200));
    file = (await popup.evaluate(() => chrome.downloads.search({}))).at(-1) as typeof file;
  }
  assert.equal(file?.state, "complete", "the file download finished");
  // (Playwright renames downloads to a GUID, so the file name itself cannot be asserted here.)
  assert.ok(file!.fileSize > 5_000, `a real recording was saved (${file!.fileSize} bytes)`);
  assert.equal((await kept())[0].saved, true, "marked as saved");
  console.log("ok  no sign-in -> record -> stop -> kept -> download", `(${file!.fileSize} bytes)`);

  // ...then the teacher signs in and uploads it
  await popup.evaluate(
    ([apiBase, token]) => chrome.storage.local.set({ apiBase, token }),
    [base, TOKEN],
  );
  await popup.evaluate((sid) => chrome.runtime.sendMessage({ type: "upload", sid }), metas[0].sid);
  await until("upload from the popup", () => completed.length > 0);
  checkUploaded();
  assert.equal(title, "Unit 5", "the title written on the recordings page goes with the video");
  console.log("ok  kept recording -> sign in -> upload", `(${drive.bytes} bytes)`);
  await context.close();

  // 4. the API fails after the video is on Drive: the recording stays, with the reason, and the retry does not send
  // the video a second time
  resetRun();
  failComplete = true;
  ({ context, id } = await launch());
  let offscreen4: Page;
  ({ offscreen: offscreen4, popup } = await startRecording(context, id, TOKEN));
  await new Promise((r) => setTimeout(r, 8_000));
  await popup.evaluate(() => chrome.runtime.sendMessage({ target: "offscreen", type: "stop" }));
  await until("the video on Drive", () => drive.done);
  assert.equal(completed.length, 0, "the API refused to complete");
  let left: { error?: string; drive?: { fileId: string } }[] = [];
  for (let i = 0; i < 50 && !left[0]?.error; i++) {
    await new Promise((r) => setTimeout(r, 200));
    left = await popup.evaluate(
      () =>
        new Promise((res) => {
          const open = indexedDB.open("meetle", 1);
          open.onsuccess = () => {
            const q = open.result.transaction("meta").objectStore("meta").getAll();
            q.onsuccess = () => res(q.result);
          };
        }),
    );
  }
  assert.equal(left.length, 1, "the recording is kept");
  assert.match(left[0].error ?? "", /500/, "with the reason");
  assert.equal(left[0].drive?.fileId, "file123456", "and where its video is on Drive");
  const manager4 = await context.newPage();
  await manager4.goto(`chrome-extension://${id}/recordings.html`);
  await manager4.waitForSelector("#rows tr");
  assert.match(await manager4.locator("#rows tr").first().innerText(), /Upload lỗi: .*500/);
  await manager4.close();

  failComplete = false;
  await popup.evaluate(
    ([apiBase, token]) =>
      chrome.runtime.sendMessage({
        target: "offscreen",
        type: "recover",
        cfg: { apiBase, token },
        upload: true,
      }),
    [base, TOKEN],
  );
  await until("the retry to tell the API", () => completed.length > 0);
  assert.equal(drive.starts, 1, "the video was sent to Drive once, not again");
  assert.equal(completed.length, 1, "the API was told once");
  void offscreen4;
  console.log(
    "ok  API down after Drive -> kept with the reason -> retry does not upload the video again",
  );
  await context.close();

  // 5. the popup on a class's Meet: the title starts as "class - lesson - " and follows the lesson that is picked
  ({ context, id } = await launch());
  const onMeet = await context.newPage();
  await onMeet.goto(`chrome-extension://${id}/popup.html`);
  await onMeet.evaluate(
    ([apiBase, token]) => chrome.storage.local.set({ apiBase, token }),
    [base, TOKEN],
  );
  await onMeet.addInitScript((url) => {
    chrome.tabs.query = (async () => [{ id: 1, url }]) as unknown as typeof chrome.tabs.query;
  }, MEET);
  await onMeet.reload();
  await onMeet.waitForSelector("#titlebox:not([hidden])");
  const box = () => onMeet.inputValue("#title");
  assert.equal(await box(), "A1 K5 - Buổi 07 - ", "filled in for the suggested lesson");
  await onMeet.locator("#title").press("End");
  await onMeet.locator("#title").pressSequentially("Unit 3");
  await onMeet.selectOption("#ses", "ses_8");
  assert.equal(await box(), "A1 K5 - Buổi 08 - Unit 3", "another lesson keeps what was written");
  if (process.env.SHOTS) {
    await onMeet.setViewportSize({ width: 340, height: 420 });
    await onMeet.screenshot({ path: `${process.env.SHOTS}/popup.png` });
  }
  await onMeet.fill("#title", "My own title");
  await onMeet.selectOption("#ses", "ses_7");
  assert.equal(await box(), "My own title", "a title of the teacher's own is left alone");
  console.log("ok  popup -> the title is filled in and follows the lesson");
  await context.close();
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("FAIL", e);
    process.exit(1);
  });
