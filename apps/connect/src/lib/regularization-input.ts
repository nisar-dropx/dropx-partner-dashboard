/** Shared by the form and API: never send missing punch times to the request RPC. */
export function regularizationClock(value: unknown) {
  const raw = String(value ?? "").trim();
  // Attendance rows use "--:--" when a punch is absent; treat that as blank.
  if (!raw || raw === "--:--" || raw === "—") return "";
  const match = raw.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "";
}

/** PostgREST time columns accept HH:MM:SS more reliably than HH:MM alone. */
export function regularizationTimeForRpc(value: string) {
  const clock = regularizationClock(value);
  return clock ? `${clock}:00` : null;
}

export function missingPunchReason(currentIn: unknown, currentOut: unknown) {
  const hasIn = Boolean(regularizationClock(currentIn));
  const hasOut = Boolean(regularizationClock(currentOut));
  if (!hasIn && !hasOut) return "missed_both";
  if (!hasIn) return "missed_in";
  if (!hasOut) return "missed_out";
  return "";
}

/**
 * Recorded punches a correction starts from. For "Missed IN" the only recorded
 * punch is really the OUT, even though the day shows it as IN; when two punches
 * exist the later one is the OUT.
 */
export function recordedClocksForReason(reason: string, inTime: string, outTime: string) {
  if (reason !== "missed_in") return { currentIn: inTime, currentOut: outTime };
  return { currentIn: "", currentOut: regularizationClock(outTime) ? outTime : inTime };
}

/**
 * A new request may be raised after a closed one, or after an approved one that
 * still left the day without an OUT (the database applies the same rule).
 */
export function canRaiseRegularization(status: string | null | undefined, inTime: string, outTime: string) {
  if (!status) return true;
  const state = status.toLowerCase();
  if (state === "approved") return Boolean(regularizationClock(inTime)) && !regularizationClock(outTime);
  return ["returned", "rejected", "cancelled"].includes(state);
}

/**
 * Clock OUT earlier than clock IN is a valid overnight shift (OUT next calendar day).
 * Matches hr_review_attendance_regularization, which adds one day when out <= in.
 * Only identical IN and OUT are rejected.
 */
export function isOvernightRegularizationPair(inTime: string, outTime: string) {
  const inClock = regularizationClock(inTime);
  const outClock = regularizationClock(outTime);
  return Boolean(inClock && outClock && outClock < inClock);
}

/** Worked minutes between two clocks; overnight OUT (< IN) adds 24h. */
export function regularizationWorkMinutes(inTime: unknown, outTime: unknown) {
  const inClock = regularizationClock(inTime);
  const outClock = regularizationClock(outTime);
  if (!inClock || !outClock || outClock === inClock) return null;
  const [inHour, inMinute] = inClock.split(":").map(Number);
  const [outHour, outMinute] = outClock.split(":").map(Number);
  let minutes = outHour * 60 + outMinute - (inHour * 60 + inMinute);
  if (minutes < 0) minutes += 24 * 60;
  return minutes;
}

export function regularizationWorkHoursLabel(inTime: unknown, outTime: unknown) {
  const minutes = regularizationWorkMinutes(inTime, outTime);
  if (minutes == null) return "—";
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function regularizationTimeInput(input: {
  reason: string;
  currentIn: string;
  currentOut: string;
  requestedIn: string;
  requestedOut: string;
}) {
  const requestsIn = ["missed_in", "incorrect_in", "missed_both", "late_in_permission"].includes(input.reason);
  const requestsOut = ["missed_out", "incorrect_out", "missed_both", "early_out_permission"].includes(input.reason);
  const missing = missingPunchReason(input.currentIn, input.currentOut);
  if (input.reason === "other" && missing) {
    const label = missing === "missed_both" ? "Missed both punches" : missing === "missed_in" ? "Missed IN punch" : "Missed OUT punch";
    throw new Error(`Other only adds remarks; it cannot fill missing punches. Select ${label} and enter the actual time${missing === "missed_both" ? "s" : ""}.`);
  }
  const inTime = regularizationClock(requestsIn ? input.requestedIn : input.currentIn);
  const outTime = regularizationClock(requestsOut ? input.requestedOut : input.currentOut);
  if (!inTime) throw new Error(requestsIn
    ? "Enter the requested IN time in 24-hour format (HH:MM)."
    : "The existing IN punch is missing. Select Missed both punches.");
  if (!outTime && requestsOut) throw new Error(
    "Enter the requested OUT time in 24-hour format (HH:MM)."
  );
  // Current OUT may be absent when only the IN punch is being corrected — that's valid.
  // The RPC stores null for requested_out_time in this case.
  if (outTime && outTime === inTime) {
    throw new Error("Requested IN and OUT times cannot be the same.");
  }
  return {
    inTime,
    outTime: outTime || "",
    inTimeRpc: `${inTime}:00`,
    outTimeRpc: outTime ? `${outTime}:00` : null,
    overnight: Boolean(outTime && outTime < inTime)
  };
}
