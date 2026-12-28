// Content script in the Meet tab, between the extension and the recorder in Meet's page (meet-main.ts), which the
// extension cannot reach. Chunks go on to the offscreen page over a port, as base64: extension messages carry JSON only.
import type { RecordInfo } from "./lib/types";

let port: chrome.runtime.Port | null = null;
let info: RecordInfo | null = null;
let reply: ((r: { ok?: true; error?: string }) => void) | null = null;
let queue: Promise<unknown> = Promise.resolve(); // keeps chunks and the end in order while blobs are read
const toPage = (m: object) => window.postMessage({ meetle: "ext", ...m }, location.origin);
const base64 = async (b: Blob) => {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

chrome.runtime.onMessage.addListener(
  (m: { type?: string; info?: RecordInfo }, _sender, sendResponse) => {
    if (m.type !== "record" || !m.info) return false;
    if (port) {
      sendResponse({ error: "Tab này đang ghi rồi." });
      return false;
    }
    info = m.info;
    reply = sendResponse;
    toPage({ type: "start" });
    return true; // answered when the page says started or error
  },
);

window.addEventListener(
  "message",
  (
    e: MessageEvent<{
      meetle?: string;
      type?: string;
      message?: string;
      data?: Blob;
      on?: boolean;
    }>,
  ) => {
    if (e.source !== window || e.data?.meetle !== "page") return;
    const d = e.data;
    if (d.type === "started" && info) {
      const p = chrome.runtime.connect({ name: "meetle-rec" });
      port = p;
      p.postMessage({ type: "begin", ...info });
      p.onMessage.addListener(
        (m: { type?: string }) => m.type === "stop" && toPage({ type: "stop" }),
      );
      // Nowhere left to save to (the extension was reloaded): stop rather than record into nothing.
      p.onDisconnect.addListener(() => {
        if (port === p) port = null;
        toPage({ type: "stop" });
      });
      reply?.({ ok: true });
    }
    if (d.type === "error") reply?.({ error: d.message });
    if (d.type === "chunk" && d.data) {
      const blob = d.data;
      queue = queue.then(async () =>
        port?.postMessage({ type: "chunk", data: await base64(blob) }),
      );
    }
    if (d.type === "silent") port?.postMessage({ type: "silent", on: d.on });
    if (d.type === "end")
      queue = queue.then(() => {
        port?.postMessage({ type: "end" });
        port?.disconnect();
        port = null;
      });
  },
);
