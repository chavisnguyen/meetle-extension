export const DEFAULT_API = "https://api.englishmaile.com";

export interface Config {
  apiBase: string;
  /** Tests only: a ready-made bearer token. Normally the offscreen page asks the background for a Google one. */
  token?: string;
}

/** What is kept in IndexedDB about one recording, next to its chunks. */
export interface Meta {
  sid: string;
  meetUrl: string;
  sessionId: string;
  startedAt: number;
  endedAt?: number;
  state: "recording" | "ready" | "uploaded";
  /** The container of the chunks; recordings made before v1.0.0 have none and are WebM. */
  mime?: "video/mp4" | "video/webm";
  /** What the teacher picked in the popup, to recognise the recording later: "IELTS K1 · Buổi 3 · 29/11 19:00". */
  label?: string;
  /** The video's title on YouTube. The teacher may write it until the upload starts; empty = the API names it. */
  title?: string;
  /** Why the last upload failed; cleared by the next try. */
  error?: string;
  /** Set once the video is uploaded (to YouTube or Drive: the API's choice, `folderId` says which): a retry then only tells the API, it never uploads the video a second time. */
  drive?: { sessionId: string; folderId: string; fileId: string };
  /** The teacher saved a copy to disk: a recovery at startup does not upload it behind their back. */
  saved?: boolean;
}

/** What a recording is of, from the popup through the Meet tab to the offscreen page that keeps it. */
export interface RecordInfo {
  meetUrl: string;
  sessionId: string;
  label?: string;
  title?: string;
  cfg: Config;
}

export type ToOffscreen =
  /** Tests only: record a generated picture and tone in the offscreen page, as if from a Meet tab. */
  | ({ target: "offscreen"; type: "fake" } & RecordInfo)
  | { target: "offscreen"; type: "stop" }
  /** The teacher changed the running recording's title. */
  | { target: "offscreen"; type: "title"; title: string }
  /** Upload one kept recording (the popup's button). */
  | { target: "offscreen"; type: "upload"; sid: string; cfg: Config }
  /** Hand one kept recording to the browser as a file download. */
  | { target: "offscreen"; type: "export"; sid: string }
  /** Finish what a crash left behind; `upload` also uploads it (only when someone is signed in). */
  | { target: "offscreen"; type: "recover"; cfg: Config; upload?: boolean };

export type ToBackground =
  | {
      type: "start";
      tab: { id: number; url: string };
      sessionId: string;
      label?: string;
      title?: string;
    }
  | { type: "stop" }
  /** The running recording has had no sound for a while, or has it again. */
  | { type: "silent"; on: boolean }
  /** `since` (ms since epoch) comes with the message that starts a recording, for the popup's clock. */
  | { type: "status"; text: string; recording?: boolean; since?: number }
  /** The teacher's token from the API (signs in through Google when there is none); `fresh` drops the cached one first (the API refused it). */
  | { type: "token"; fresh?: boolean }
  /** Is anyone signed in? Recording works without; only the upload needs it. */
  | { type: "signedIn" }
  | { type: "upload"; sid: string }
  | { type: "export"; sid: string }
  /** From the offscreen page: a blob URL of a recording to save (service workers cannot make blob URLs). */
  | { type: "download"; url: string; filename: string };
