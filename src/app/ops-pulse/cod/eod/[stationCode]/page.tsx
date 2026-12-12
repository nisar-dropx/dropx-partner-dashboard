import { redirect } from 'next/navigation';
import { PageHead } from '@/components/page-head';
import { CodSectionTabs } from '@/components/cod-section-tabs';
import { requirePagePermission } from '@/lib/authorization';
import { loadCodStatusLocations } from '@/lib/ops-pulse/cod-status-server';
import { CodEodStationClient } from '../eod-station-client';

export const dynamic = 'force-dynamic';

export default async function CodEodStationPage({
  params,
}: {
  params: { stationCode?: string };
}) {
  const auth = await requirePagePermission('cod_reports', 'access');
  const rawCode = String(params.stationCode ?? '').trim();
  const stationCode = decodeURIComponent(rawCode).trim().toUpperCase();

  try {
    const locations = await loadCodStatusLocations(auth);
    const location = locations.find(
      (entry) => String(entry.station_code ?? '').trim().toUpperCase() === stationCode,
    );
    if (!stationCode || !location) {
      redirect('/unauthorized?page=cod_reports&action=access');
    }

    const resolved = location;
    const placeBits = [resolved.city, resolved.state].filter(Boolean).join(', ');
    const stationName = String(resolved.station_name ?? '').trim();

    return (
      <>
        <PageHead
          eyebrow="Ops Pulse · Station drill-down"
          title={stationCode}
          subtitle={
            stationName
              ? `${stationName}${placeBits ? ` · ${placeBits}` : ''} · Live COD · EOD`
              : 'Live expected, collected, short/excess and DA cash-sheet status'
          }
        />
        <CodSectionTabs active="eod" />
        <CodEodStationClient stationCode={stationCode} locationId={resolved.id} />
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
