"use client";

import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";

/** A fresh read can confirm a saved request even if the action response stalls. Never repeat the POST. */
export function ExpenseSubmissionProgress({ id }: { id: string }) {
  const { pending } = useFormStatus();
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!pending) { setMessage(""); return; }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check(attempt: number) {
      setMessage("Checking the saved request. Please don’t submit again.");
      const timeout = setTimeout(() => controller.abort(), 7000);
      try {
        const response = await fetch("/api/payments/track?q=" + encodeURIComponent(id), {
          cache: "no-store", signal: controller.signal
        });
        if (response.ok) {
          const row = await response.json();
          if (row.requestNo && row.status && row.status !== "Draft") {
            setMessage(`Request ${row.requestNo} · ${row.status}. No need to resubmit.`);
            return;
          }
        }
        if (!controller.signal.aborted && attempt < 4 && (response.ok || response.status === 404)) {
          timer = setTimeout(() => check(attempt + 1), 5000);
          return;
        }
      } catch {
        // A connection failure does not establish whether a write succeeded.
      } finally {
        clearTimeout(timeout);
      }
      setMessage("Submission isn’t confirmed yet. Check recent requests before retrying.");
    }
    timer = setTimeout(() => check(1), 6000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [pending, id]);
  return pending && message ? (
    <p role="status">{message} <a href="/payments/expense-request" target="_blank" rel="noopener noreferrer">View recent requests ↗</a></p>
  ) : null;
}
