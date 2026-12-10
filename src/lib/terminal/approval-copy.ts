// In-app terminal: what the "waiting for your approval" bar under a session
// says and which buttons it shows (card 688). Wording follows the approved mock
// (docs/terminal-approval-bar-mock.html). Pure, so the component only draws
// what this returns and the test pins every string.
//
// SAFETY: the two lines typed into a session ("Carry on" and "Tell it to
// redo") are fixed sentences. The only thing that is ever put into them is the
// card number, and only when it is a whole number above zero. Nothing from a
// card, a step or any other board field is ever typed.

export type ApprovalStatus = "waiting" | "approved" | "sent_back";
export type ApprovalAction = "dismiss" | "open" | "carryOn" | "redo" | "cancel";
/** Why a request to carry on is being held (card 1145). */
export type QueuedReason = "draft" | "busy" | "asking" | "reconnecting";

export interface ApprovalStripInput {
  status: ApprovalStatus;
  /** Set while the session will be told by itself once it is free: shows the queued bar. */
  queuedReason?: QueuedReason;
  stepTitle: string;
  taskNumber: number | null;
  cardTitle: string;
  /** How many OTHER live notices this tab has (shown as "and N more"). */
  moreCount?: number;
  /** The tab is connected, so a line can be typed into it. */
  connected: boolean;
}

export interface ApprovalActionSpec {
  action: ApprovalAction;
  label: string;
  /** Set when the button is greyed out; the hint shown for it. */
  disabledReason?: string;
}

export interface ApprovalStripCopy {
  variant: ApprovalStatus;
  /** True for the queued bar (a spinner, one Cancel button). */
  queued: boolean;
  /** Bold-less lead text, e.g. "Waiting for your approval:". */
  title: string;
  stepTitle: string;
  /** "#688 Card title" (just the title when the card has no number). */
  cardText: string;
  detail: string;
  actions: ApprovalActionSpec[];
}

export const RECONNECT_FIRST = "Reconnect first";

function validNumber(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0;
}

/** The fixed line typed by "Carry on". Null (button hidden) unless the card number is a whole number above zero. */
export function carryOnLine(taskNumber: number | null | undefined): string | null {
  if (!validNumber(taskNumber)) return null;
  return `I approved the waiting step on card #${taskNumber} on the board. Carry on.`;
}

/** The fixed line typed by "Tell it to redo". Same rule for the card number. */
export function redoLine(taskNumber: number | null | undefined): string | null {
  if (!validNumber(taskNumber)) return null;
  return `I sent the waiting step on card #${taskNumber} back on the board with a note. Read my note there and redo it.`;
}

// The grey line on the queued bar. Wording is the approved mock's, word for word.
export const QUEUED_DETAIL: Record<QueuedReason, string> = {
  draft: "You have unsent text in this session. It'll carry on after you send or clear it.",
  busy: "It's busy. It'll carry on when it finishes what it's doing.",
  asking: "It's asking you something. Answer it, then it'll carry on.",
  reconnecting: "Reconnecting. It'll carry on once it's back.",
};

export function approvalStripCopy(input: ApprovalStripInput): ApprovalStripCopy {
  const { status, stepTitle, taskNumber, cardTitle, moreCount = 0, connected, queuedReason } = input;
  const cardText = validNumber(taskNumber) ? `#${taskNumber} ${cardTitle}` : cardTitle;
  const more = moreCount > 0 ? ` and ${moreCount} more waiting.` : "";
  const base = { stepTitle, cardText };
  const typed = (action: "carryOn" | "redo", label: string): ApprovalActionSpec[] => {
    const line = action === "carryOn" ? carryOnLine(taskNumber) : redoLine(taskNumber);
    if (line === null) return [];
    return [{ action, label, ...(connected ? {} : { disabledReason: RECONNECT_FIRST }) }];
  };

  if (queuedReason && (status === "approved" || status === "sent_back")) {
    return {
      ...base,
      variant: status,
      queued: true,
      title: status === "approved" ? "Approved:" : "Sent back:",
      detail: QUEUED_DETAIL[queuedReason],
      actions: [{ action: "cancel", label: "Cancel" }],
    };
  }
  if (status === "approved") {
    return {
      ...base,
      queued: false,
      variant: "approved",
      title: "Approved:",
      detail: `The session is still waiting. Tell it to carry on.${more}`,
      actions: [{ action: "dismiss", label: "Dismiss" }, ...typed("carryOn", "Carry on")],
    };
  }
  if (status === "sent_back") {
    return {
      ...base,
      queued: false,
      variant: "sent_back",
      title: "Sent back:",
      detail: `Your note is on the card. Tell the session to redo it.${more}`,
      actions: [{ action: "dismiss", label: "Dismiss" }, ...typed("redo", "Tell it to redo")],
    };
  }
  return {
    ...base,
    queued: false,
    variant: "waiting",
    title: "Waiting for your approval:",
    detail: `Read it in full and approve it, or send it back with a note.${more}`,
    actions: [{ action: "dismiss", label: "Dismiss" }, { action: "open", label: "Open to review" }],
  };
}
