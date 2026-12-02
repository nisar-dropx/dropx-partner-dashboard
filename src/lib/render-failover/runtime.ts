import { loadConfig } from "./config.ts";
import type { OrchestratorDeps } from "./orchestrator.ts";
import { createRenderClient } from "./render-client.ts";
import { createPortal, createStore, httpHealthProbe, type Db } from "./store.ts";

/** The DropX company whose Report Bot worker is failed over. */
export const COMPANY_ID = "43866344-b550-4e8a-9a2d-9d23f3d8a997";

type Env = Record<string, string | undefined>;

/**
 * Wires the orchestrator to the real Render API, the portal database and the health probe.
 * Shared by the cron route and the operator CLI so both run exactly the same logic.
 */
export function buildDeps(input: { env: Env; db: Db; owner: string; deadlineMs?: number; modeOverride?: "dry-run" | "live" }): OrchestratorDeps {
  const cfg = loadConfig(input.env);
  if (input.modeOverride && cfg.mode !== "off") cfg.mode = input.modeOverride;
  const clientFor = (id: "A" | "B") => (cfg.accounts[id] ? createRenderClient({ apiKey: cfg.accounts[id]!.apiKey }) : null);
  return {
    cfg,
    store: createStore(input.db, input.owner),
    portal: createPortal(input.db, COMPANY_ID),
    render: { A: clientFor("A"), B: clientFor("B") },
    health: httpHealthProbe,
    now: () => new Date(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    portalUrl: (input.env.OPS_APP_URL?.trim() || "https://ops.dropxlogistics.com").replace(/\/+$/, ""),
    deadlineMs: input.deadlineMs
  };
}
