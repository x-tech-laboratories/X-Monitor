// The small pieces every view shares: a status's tone, a value marked with its status, the toast after an action,
// and asking before one runs.

import { Badge, ColorDot, MonitorBadge, monitor_status_words, sentence_case, state_words, type MonitorStatus, type Tone } from "@x-tech-laboratories/x-app/web/react/badges";
import { ConfirmDialog, open_dialog } from "@x-tech-laboratories/x-app/web/react/dialog";
import { toast } from "@x-tech-laboratories/x-app/web/react/toasts";

import { color_for, STATUS_COLORS } from "../shared/charts.ts";
import type { ActionReply } from "../shared/page_view.ts";
import { state_mark } from "../shared/page_view.ts";

// ── Status ───────────────────────────────────────────────────────────────────

const is_monitor_status = (state: string): state is MonitorStatus => Object.hasOwn(monitor_status_words, state);

// A status's tone, the same as its word in X-App's shared vocabulary, so a tile, a dot and a badge agree; a word drawn
// as a fact, with no tone, colours a tile or a dot as a grey state.
export function tone_of(state: string | null | undefined): Tone {
  if (!state) return "none";
  if (state === "offline") return state_words.offline[1];
  return (is_monitor_status(state) ? state_words[monitor_status_words[state]][1] : undefined) ?? "none";
}

// A status's colour as a Halon token.
export function status_color(state: string | null | undefined): string {
  return state && Object.hasOwn(STATUS_COLORS, state) ? STATUS_COLORS[state as keyof typeof STATUS_COLORS] : color_for(null);
}

// A monitor's status as a badge, in X-App's shared words; a state it does not know shows as itself, in sentence case.
export function StatusBadge({ state }: { state: string }) {
  if (is_monitor_status(state)) return <MonitorBadge status={state} />;
  return <Badge tone={tone_of(state)}>{sentence_case(state)}</Badge>;
}

// A value marked with its status: a word becomes a badge, a measured number takes the status colour.
export function StateValue({ text, state }: { text: string; state: string | null }) {
  if (state === null) return <>{text}</>;
  if (state_mark(text) === "color") return <span className={`tone-${tone_of(state)}`}>{text}</span>;
  return <Badge tone={tone_of(state)}>{text}</Badge>;
}

// A dot in a status's colour, such as in the sidebar tree.
// A status as a dot in its colour, set before a name; X-App's ColorDot, so it keeps its size inline.
export function StatusDot({ state }: { state: string }) {
  return <ColorDot color={status_color(state)} />;
}

// ── Outcomes ─────────────────────────────────────────────────────────────────

const REPLY_TONES: Record<ActionReply["tone"], "good" | "bad" | "warn" | "info"> = { positive: "good", negative: "bad", warning: "warn", info: "info" };

// Shows what the server said about an action, poll or toggle.
export function notify(reply: Pick<ActionReply, "notice" | "tone">): void {
  toast(reply.notice, { tone: REPLY_TONES[reply.tone] });
}

// Shows a failed call's reason.
export function notify_error(error: unknown): void {
  toast(error instanceof Error ? error.message : String(error), { tone: "bad" });
}

// ── Confirming ───────────────────────────────────────────────────────────────

// Asks the user to confirm `text`, resolving true only on an explicit yes.
export function confirmed(text: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    open_dialog((close) => (
      <ConfirmDialog
        options={{ title: "Please confirm", message: <p className="pre-wrap">{text}</p>, confirm_label: "Confirm", danger: true, run: async () => { answered = true; resolve(true); } }}
        on_close={() => {
          close();
          if (!answered) resolve(false);
        }}
      />
    ));
  });
}
