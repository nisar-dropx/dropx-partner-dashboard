import { AppShell } from "@/components/app-shell";
import { requirePagePermission } from "@/lib/authorization";
import { physicalAuditAccess } from "@/lib/ops-pulse/physical-audit-server";
import { PhysicalAuditWorkspace } from "./workspace";
export const dynamic = "force-dynamic";
export default async function PhysicalAuditPage() {
  await requirePagePermission("station_audits", "access");
  const { stations, auth } = await physicalAuditAccess();
  return (
    <AppShell active="Operations" pageCode="station_audits">
      <PhysicalAuditWorkspace
        stations={stations}
        resumeScope={`${auth.companyId}:${auth.userId}`}
        readOnly={Boolean(auth.readOnly)}
      />
    </AppShell>
  );
}
