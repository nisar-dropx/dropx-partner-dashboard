"use client";

import { AssociateEntryBuilder, type AssociateOption, type SavedCashSummary } from "./associate-entry-builder";

export function MissingDerPanel({
  associates,
  businessDate,
  canEdit,
  driversReady = true,
  initiallyHiddenProviderIds = [],
  savedCashEntries = [],
  locationId,
  returnHref,
  stationCode,
  stationLabel
}: {
  associates: AssociateOption[];
  businessDate: string;
  canEdit: boolean;
  driversReady?: boolean;
  initiallyHiddenProviderIds?: string[];
  savedCashEntries?: SavedCashSummary[];
  locationId: string;
  returnHref: string;
  stationCode: string;
  stationLabel: string;
}) {
  return (
    <details className="panel reconciliation-support-panel">
      <summary>
        Add manual associate (Other)
        {!driversReady ? " (waiting for drivers…)" : ""}
      </summary>
      <div className="panel-body">
        {!driversReady ? (
          <p className="subtle">
            Locked until driver denominations finish loading. Use Refresh drivers if this stays pending.
          </p>
        ) : (
          <>
            <p className="subtle" style={{ marginBottom: 12 }}>
              All station DB, cash-recon, and unmapped Amazon drivers are listed in <strong>Collect cash</strong> above.
              Use this panel only for a manual associate who is not in that list.
            </p>
            <AssociateEntryBuilder
              associates={associates}
              businessDate={businessDate}
              canEdit={canEdit}
              initiallyHiddenProviderIds={initiallyHiddenProviderIds}
              savedCashEntries={savedCashEntries}
              locationId={locationId}
              returnHref={returnHref}
              stationCode={stationCode}
              stationLabel={stationLabel}
              emptyHint="Manual associate entry is unavailable."
            />
          </>
        )}
      </div>
    </details>
  );
}
