# Testing the extension, step by step

For the maintainers: it needs the API (a private repo) running locally and a real Google account.

Nothing here has been run against real Google or a real Meet call yet. Stop at the first thing that fails.

## 0. Already green (no Google)

The API's own Go tests (in its private repo), and here `pnpm test`, `pnpm exec tsc --noEmit` and `pnpm e2e`: the built extension in a real Chromium against a fake API and Drive (record -> stop -> upload; a crash -> reopen -> the leftover uploads; no sign-in -> record -> stop -> kept -> download -> upload), and `e2e/meet.ts`: the real recording path (tab capture, `meet-main.ts`, `meet-relay.ts`) on a stand-in Meet page with a real WebRTC call, checking with ffmpeg that both voices are there and that the teacher is silent while muted. Needs `pnpm exec playwright install chromium` once, and ffmpeg. It does not cover the Google sign-in or real Meet, nor that the tab keeps playing while recorded (headless Chrome never reports a tab as audible).

## 1. Google setup (once)

Nothing new: the extension signs in through the admin's Google OAuth client (`GOOGLE_CLIENT_FILE`, `API_PUBLIC_URL`). For a local run, `http://localhost:8080/api/google/callback` must be among that client's redirect URIs.

## 2. The API on your Mac

1. The bot's Drive `token.json` saved on your Mac, e.g. `~/maile-test/token.json` (a throwaway Drive folder if you can).
2. The API's local environment (its `.env`, gitignored):
   ```
   GOOGLE_CLIENT_FILE=<the OAuth client json>
   DRIVE_TOKEN_FILE=/path/to/maile-test/token.json
   ```
3. Run the API (`make run` in its repo, :8080).
4. In the admin (or API), a **teacher whose email is the Google account in your Chrome**, active, and a class taught by them whose Meet link is a real Meet you can open.

## 3. The real extension (10 minutes)

1. `pnpm install && pnpm build`, then `chrome://extensions` -> Developer mode -> Load unpacked -> this repo's `dist/`. Check the extension's ID there is `aajgajillngiplhejehdipnapoimbpmk`.
2. Point it at your Mac: in the extension's service worker console (`chrome://extensions` -> Inspect views), `chrome.storage.local.set({apiBase:"http://localhost:8080"})` (needs `http://localhost/*` in `public/manifest.json` host_permissions, already there for development).
3. Open the class's Meet link, join (a second device or account as the "student"), talk ~2 minutes.
4. Popup: a Google window opens the first time (pick the teacher's account) and closes by itself. The class name and a pre-selected lesson must show. Ghi lại, then Bắt đầu ghi in the Meet page and Allow in Chrome's dialog, tab audio on (no mic prompt: the extension never opens the mic). Then Dừng & upload; wait for "Đã upload lên Drive."
5. Check: the video plays in Drive with BOTH voices and the screen; the lesson is `completed` with the link.

## 4. What the cases break

- Not signed in (never signed in, or Đăng xuất): the popup still offers Ghi lại; Dừng & lưu keeps the recording in the list; Tải về saves a playable `.mp4` (Quicktime opens it); Đăng nhập để upload signs in and uploads it.
- A Meet that is no class's: the popup warns and still records; the file lands in the Drive folder `Other`.
- An email that is not an active teacher (or a deactivated one): the sign-in is refused and the popup says so; recording and downloading still work.
- Close the Meet tab mid-recording: it must stop and upload.
- A MacBook without headphones, a phone in the same Meet: while recording, the phone hears no echo, and the teacher still hears the phone. Mute in Meet and speak: that span of the recording has no teacher voice. Mute the phone and speak on the MacBook: the teacher IS in the recording. The phone's voice is in it too: listen before every release that touches the sound.
- Quit Chrome mid-recording, reopen it: the leftover uploads on its own if signed in; otherwise it appears in the popup's list.
- Record 70+ minutes with 2 people: the call must NOT be cut at 60 minutes. This is the guess behind the whole idea; test it before telling anyone it works.

Before production: remove `http://localhost/*` from `public/manifest.json` host_permissions.
