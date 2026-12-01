"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { auditScanTones, type AuditScanTone } from "@/lib/ops-pulse/audit-scan-feedback";

const preference = "physical-audit-sounds";
export function useScanSounds() {
  const [enabled, setEnabled] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const enabledRef = useRef(true);
  const context = useRef<AudioContext | null>(null);
  useEffect(() => {
    try {
      enabledRef.current = localStorage.getItem(preference) !== "off";
      setEnabled(enabledRef.current);
    } catch { /* Sound remains optional if storage is unavailable. */ }
    return () => { void context.current?.close().catch(() => undefined); context.current = null; };
  }, []);
  const arm = useCallback(() => {
    if (!enabledRef.current) return;
    if (context.current?.state === "running") return;
    try {
      const Constructor = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Constructor) { setUnavailable(true); return; }
      context.current ??= new Constructor();
      void context.current.resume().then(() => setUnavailable(false)).catch(() => setUnavailable(true));
    } catch { setUnavailable(true); }
  }, []);
  const play = useCallback((tone: AuditScanTone) => {
    if (!enabledRef.current) return;
    const audio = context.current;
    if (!audio || audio.state !== "running") { setUnavailable(true); return; }
    try {
      for (const [frequency, duration, delay] of auditScanTones[tone]) {
        const oscillator = audio.createOscillator(), gain = audio.createGain();
        const start = audio.currentTime + delay;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(.18, start + .008);
        gain.gain.exponentialRampToValueAtTime(.001, start + duration);
        oscillator.connect(gain); gain.connect(audio.destination);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(start); oscillator.stop(start + duration + .01);
      }
    } catch { setUnavailable(true); }
  }, []);
  const toggle = useCallback(() => {
    enabledRef.current = !enabledRef.current;
    setEnabled(enabledRef.current);
    try { localStorage.setItem(preference, enabledRef.current ? "on" : "off"); } catch { /* optional preference */ }
    if (enabledRef.current) arm();
  }, [arm]);
  const test = useCallback(async (tone: AuditScanTone = "success") => {
    arm();
    try { await context.current?.resume(); play(tone); } catch { setUnavailable(true); }
  }, [arm, play]);
  return { enabled, unavailable, arm, play, toggle, test };
}
