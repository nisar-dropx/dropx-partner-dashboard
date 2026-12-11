import { AppShell } from "@/components/app-shell";
import { DsOperationsTabs } from "@/components/ds-operations-tabs";
import { PageHead } from "@/components/page-head";
import { canViewDsOperations } from "@/lib/ops-pulse/ds-live-performance-access";
import { requireDsOperationsAccess } from "@/lib/ops-pulse/ds-live-performance-guard";
import {
  loadNetworkHealthSnapshots,
  type NetworkHealthDashboardPayload
} from "@/lib/ops-pulse/ds-network-health";
import { DsNetworkHealthView } from "./ds-network-health-view";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export default async function DarkStoreNetworkHealthPage() {
  const authorization = await requireDsOperationsAccess("ds_live_performance");
  const canViewLive = canViewDsOperations(authorization, "ds_live_performance");
  const canViewPpi = canViewDsOperations(authorization, "ds_ppi");
  const canViewSite = canViewDsOperations(authorization, "ds_site_summary");
  const canViewDatoms = canViewDsOperations(authorization, "ds_datoms");
  const canViewPulse = canViewDsOperations(authorization, "ds_workforce_pulse");
  const canViewPolicies = canViewDsOperations(authorization, "ds_message_policies");

  let error: string | null = null;
  let payload: NetworkHealthDashboardPayload | null = null;
  try {
    payload = await loadNetworkHealthSnapshots(authorization);
  } catch (err) {
    error = err instanceof Error ? err.message : "Unable to load Network Health.";
  }

  return (
    <AppShell active="Operations" pageCode="ds_live_performance">
      <main className="ops-command-center performance-workspace dark-store">
        <PageHead
          eyebrow="Ops Pulse · Dark Store"
          title="Load Balancer"
          subtitle="WAN redundancy, internet speed & bufferbloat load tests, multi-PC monitor health, and connected devices vs shift headcount (+15)."
          action={<span className="status-pill good">Live · 5-min probe</span>}
        />
        <DsOperationsTabs
          active="network"
          canViewLive={canViewLive}
          canViewPpi={canViewPpi}
          canViewSite={canViewSite}
          canViewDatoms={canViewDatoms}
          canViewPulse={canViewPulse}
          canViewPolicies={canViewPolicies}
        />
        {error ? (
          <section className="panel message-panel error">
            <div className="panel-body">
              <strong>Unable to load Network Health</strong>
              <p className="subtle" style={{ marginTop: 6 }}>{error}</p>
            </div>
          </section>
        ) : payload ? (
          <DsNetworkHealthView initial={payload} />
        ) : null}
      </main>
    </AppShell>
  );
}
