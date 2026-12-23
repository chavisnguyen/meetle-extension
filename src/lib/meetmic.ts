/**
 * Meet's own mic button: true when muted, undefined when there is none (not in the call yet). A second guard beside the
 * sent track itself (meet-main.ts), in case Meet ever mutes by not encoding rather than by silencing the track.
 */
// ponytail: reads Meet's DOM (the button's icon "mic"/"mic_off" and its data-is-muted, as turbozver/MeetRecorder
// does); a Meet redesign makes it return undefined, and the sent track alone decides. Seen Dec 2026.
export function meetMicMuted(doc: Pick<Document, "querySelectorAll"> = document) {
  for (const b of doc.querySelectorAll("button, [role=button]")) {
    const icons = [...b.querySelectorAll("i, .google-symbols")].map((i) => i.textContent?.trim());
    if (!icons.includes("mic") && !icons.includes("mic_off")) continue;
    const flag = b.getAttribute("data-is-muted");
    return flag ? flag === "true" : icons.includes("mic_off");
  }
  return undefined;
}
