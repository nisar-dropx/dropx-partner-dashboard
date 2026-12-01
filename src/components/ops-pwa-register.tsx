"use client";

import { opsDemoPaths } from "@/lib/ops-pulse/demo/surface";
import { useEffect, useState } from "react";

export function OpsPwaRegister({ release }: { release: string | null }) {
  const [updateReady, setUpdateReady] = useState(false);

  useEffect(() => {
    if (!release || (opsDemoPaths as readonly string[]).includes(window.location.pathname)) return;
    let disposed = false;
    let inFlight = false;
    let lastCheck = 0;
    let controller: AbortController | null = null;
    const checkRelease = async () => {
      if (document.visibilityState !== "visible" || inFlight || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      inFlight = true;
      const requestController = new AbortController();
      controller = requestController;
      const timeout = window.setTimeout(() => requestController.abort(), 10_000);
      try {
        const response = await fetch("/api/ops-pulse/release", { cache: "no-store", signal: requestController.signal });
        if (!response.ok) return;
        const data = await response.json();
        if (!disposed && typeof data.release === "string" && data.release && data.release !== release) setUpdateReady(true);
      } catch {
        // A network failure is not evidence of a new release.
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
    };
    void checkRelease();
    const interval = window.setInterval(() => void checkRelease(), 5 * 60_000);
    document.addEventListener("visibilitychange", checkRelease);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", checkRelease);
    };
  }, [release]);

  useEffect(() => {
    if ((opsDemoPaths as readonly string[]).includes(window.location.pathname)) return;
    if (!("serviceWorker" in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    const onControllerChange = () => {
      // Never interrupt an in-progress form. Let the operator choose when to
      // reload a newly activated release.
      if (hadController) setUpdateReady(true);
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    const register = () => navigator.serviceWorker.register("/sw.js", { scope: "/" })
      .then((registration) => registration.update())
      .catch(() => undefined);
    if (document.readyState === "complete") void register();
    else window.addEventListener("load", register, { once: true });
    return () => {
      window.removeEventListener("load", register);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
    };
  }, []);

  if (!updateReady) return null;
  return (
    <div className="ops-release-update" role="status" aria-live="polite">
      <span>A newer OpsPulse version is ready.</span>
      <button type="button" onClick={() => window.location.reload()}>Reload now</button>
    </div>
  );
}
