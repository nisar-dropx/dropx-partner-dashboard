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
          subtitle="Route close, OpsPulse cash-sheet completion, SCC roster misses, BoardRTS, and the end-of-day cash certificate."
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
