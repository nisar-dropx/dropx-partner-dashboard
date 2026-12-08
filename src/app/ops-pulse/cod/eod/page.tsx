import { PageHead } from '@/components/page-head';
import { CodSectionTabs } from '@/components/cod-section-tabs';
import { requirePagePermission } from '@/lib/authorization';
import { loadCodStatusLocations } from '@/lib/ops-pulse/cod-status-server';
import { CodEodClient } from './eod-client';

export const dynamic = 'force-dynamic';

export default async function CodEodPage() {
  const auth = await requirePagePermission('cod_reports', 'access');
  try {
    const locations = await loadCodStatusLocations(auth);
    return (
      <>
        <PageHead
          eyebrow="Operations · COD"
          title="EOD cash · RTS"
          subtitle="Cash sheet → driver validation → deposit & summary, plus SCC misses, BoardRTS, and the EOD cash certificate. Click a station for DA detail."
        />
        <CodSectionTabs active="eod" />
        <CodEodClient locationIds={locations.map((row) => row.id)} />
      </>
    );
  } catch {
    return (
      <>
        <PageHead title="EOD cash · RTS" subtitle="Locations could not be loaded. Please reload to try again." />
        <CodSectionTabs active="eod" />
      </>
    );
  }
}
