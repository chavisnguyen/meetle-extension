// The sign-in as the popup and the recordings page share it. Recording needs none; only the upload does.
import type { ToBackground } from "./types";

/** The token is "<base64url(email|expiry)>.<signature>": the email is only for showing whose it is. */
export const tokenEmail = (t: string) => {
  try {
    return atob(t.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")).split("|")[0];
  } catch {
    return "";
  }
};

export const storedToken = async () =>
  ((await chrome.storage.local.get("token")) as { token?: string }).token;

/** Opens the Google sign-in. Returns the failure's text, or undefined when signed in. */
export async function signIn(): Promise<string | undefined> {
  const r = (await chrome.runtime.sendMessage({ type: "token" } satisfies ToBackground)) as {
    token?: string;
    error?: string;
  };
  return r.token ? undefined : (r.error ?? "Đăng nhập không thành công.");
}
