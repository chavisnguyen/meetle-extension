/**
 * Meet's own mic button: true when muted, undefined when there is none (not in the call yet). A second guard beside the
 * sent track itself (meet-main.ts), in case Meet ever mutes by not encoding rather than by silencing the track.
 *
 * Students' tiles carry "mic_off" buttons too, and come first in the page: a muted student once silenced the teacher
 * for a whole lesson (26/12/2026). So the teacher counts as muted only when every such button says so: at worst the
 * track alone decides, never a lost voice.
 */
// ponytail: reads Meet's DOM (the button's icon "mic"/"mic_off" and its data-is-muted, as turbozver/MeetRecorder
// does); a Meet redesign makes it return undefined, and the sent track alone decides. Seen Dec 2026.
export function meetMicMuted(doc: Pick<Document, "querySelectorAll"> = document) {
  const flagged: boolean[] = []; // buttons with data-is-muted: Meet's own controls
  const plain: boolean[] = [];
  for (const b of doc.querySelectorAll("button, [role=button]")) {
    const icons = [...b.querySelectorAll("i, .google-symbols")].map((i) => i.textContent?.trim());
    if (!icons.includes("mic") && !icons.includes("mic_off")) continue;
    const flag = b.getAttribute("data-is-muted");
    if (flag) flagged.push(flag === "true");
    else plain.push(!icons.includes("mic"));
  }
  const all = flagged.length ? flagged : plain;
  return all.length ? all.every(Boolean) : undefined;
}
