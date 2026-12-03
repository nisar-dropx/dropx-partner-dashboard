import { AppShell } from "@/components/app-shell";
import { DsOperationsTabs } from "@/components/ds-operations-tabs";
import { PageHead } from "@/components/page-head";
import { canViewDsOperations } from "@/lib/ops-pulse/ds-live-performance-access";
import { requireDsOperationsAccess } from "@/lib/ops-pulse/ds-live-performance-guard";
import { loadIrtSnapshots, type IrtSnapshotPayload } from "@/lib/ops-pulse/irt-snapshots";
import { DsIrtView } from "./ds-irt-view";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export default async function DarkStoreIrtPage() {
  // Same grant as Live performance: the IRT data is part of the Dark Store Operations workspace.
  const authorization = await requireDsOperationsAccess("ds_live_performance");
  const canViewLive = canViewDsOperations(authorization, "ds_live_performance");
  const canViewPpi = canViewDsOperations(authorization, "ds_ppi");
  const canViewSite = canViewDsOperations(authorization, "ds_site_summary");
  const canViewDatoms = canViewDsOperations(authorization, "ds_datoms");
  const canViewPulse = canViewDsOperations(authorization, "ds_workforce_pulse");
  const canViewPolicies = canViewDsOperations(authorization, "ds_message_policies");

  let error: string | null = null;
  let payload: IrtSnapshotPayload | null = null;
  try {
    payload = await loadIrtSnapshots(authorization);
  } catch (err) {
    error = err instanceof Error ? err.message : "Unable to load IRT.";
  }

  return (
    <AppShell active="Operations" pageCode="ds_live_performance">
      <main className="ops-command-center performance-workspace dark-store">
        <PageHead
          eyebrow="Ops Pulse · Dark Store"
          title="IRT"
          subtitle="Inbound reconciliation per dark store — pending ACKs, stow progress, ageing inventory and recon issues."
          action={<span className="status-pill good">FSD · Admin · IST</span>}
        />
        <DsOperationsTabs
          active="irt"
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
              <strong>Unable to load IRT</strong>
              <p className="subtle" style={{ marginTop: 6 }}>{error}</p>
            </div>
          </section>
        ) : payload ? (
          <DsIrtView initial={payload} />
        ) : null}
      </main>
    </AppShell>
  );
}
