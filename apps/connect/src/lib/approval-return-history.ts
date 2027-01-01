export type PreviousReturn = {
  returnedAt: string | null;
  note: string;
  returnedBy?: string | null;
};

export function previousReturnFromFields(note: unknown, returnedAt?: unknown, returnedBy?: unknown): PreviousReturn | null {
  const text = String(note ?? "").trim();
  if (!text) return null;
  const actor = String(returnedBy ?? "").trim();
  const at = String(returnedAt ?? "").trim();
  return {
    note: text,
    returnedAt: at || null,
    returnedBy: actor || null
  };
}

type RosterHistoryRound = {
  archivedAt?: unknown;
  planStatus?: unknown;
  decisionNote?: unknown;
  steps?: Array<{ status?: unknown; decision_note?: unknown; decided_at?: unknown }>;
};

/** Last return recorded on a roster after a prior round was archived for resubmission. */
export function lastRosterReturn(history: unknown): PreviousReturn | null {
  if (!Array.isArray(history)) return null;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const round = history[index] as RosterHistoryRound | null;
    if (!round || typeof round !== "object") continue;
    const steps = Array.isArray(round.steps) ? round.steps : [];
    const returnedStep = [...steps].reverse().find((step) => String(step?.status ?? "") === "returned");
    const planReturned = String(round.planStatus ?? "") === "returned";
    if (!returnedStep && !planReturned) continue;
    // The latest return is the one that sent this roster back. An empty note on
    // that round must not fall through to an older return.
    return previousReturnFromFields(
      returnedStep?.decision_note || round.decisionNote,
      returnedStep?.decided_at || round.archivedAt
    );
  }
  return null;
}

/** After a location package is returned and the worker resubmits, status is pending
 *  but the last return note stays on the same review row until the next decision. */
export function previousLocationReturn(status: unknown, reviewRemarks: unknown, reviewedAt?: unknown): PreviousReturn | null {
  if (String(status ?? "") !== "pending") return null;
  return previousReturnFromFields(reviewRemarks, reviewedAt);
}

export function lastExpenseReturnFromEvents(events: unknown): PreviousReturn | null {
  if (!Array.isArray(events)) return null;
  const returned = events
    .filter((event) => event && typeof event === "object" && String((event as { event_type?: unknown }).event_type ?? "") === "returned")
    .sort((left, right) => Date.parse(String((right as { created_at?: unknown }).created_at ?? 0)) - Date.parse(String((left as { created_at?: unknown }).created_at ?? 0)));
  const latest = returned[0] as { comments?: unknown; created_at?: unknown; actor_name?: unknown } | undefined;
  if (!latest) return null;
  return previousReturnFromFields(latest.comments, latest.created_at, latest.actor_name);
}

export function isMissingColumnError(message: unknown, column: string) {
  const text = String(message ?? "");
  return new RegExp(column, "i").test(text) && /does not exist|schema cache|column/i.test(text);
}
