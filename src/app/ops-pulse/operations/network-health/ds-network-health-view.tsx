"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  HardDrive,
  Loader2,
  Plus,
  RefreshCw,
  Router,
  ShieldAlert,
  Tag,
  Trash2,
  Wifi,
  WifiOff
} from "lucide-react";
import type {
  NetworkHealthDashboardPayload,
  NetworkHistoryRow,
  NetworkStoreRow,
  StoreDeviceTagRow
} from "@/lib/ops-pulse/ds-network-health";
import type { DeviceCategory, NetworkDeviceEntry, NetworkStatus } from "@/lib/ops-pulse/ds-network-integrity";
import s from "./network-health.module.css";

const REFRESH_MS = 60_000;

const STATUS_LABEL: Record<NetworkStatus, string> = {
  critical: "Critical",
  warning: "Warning",
  healthy: "Healthy",
  offline: "Offline / No data"
};

const CATEGORY_LABEL: Record<DeviceCategory, string> = {
  personal_device: "Personal phone",
  unknown: "Unknown",
  work_scanner: "Work scanner",
  infrastructure: "Infrastructure"
};

type DetailTab = "overview" | "speed" | "devices" | "tags";

function ageLabel(minutes: number | null) {
  if (minutes == null) return "Never reported";
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const h = Math.floor(minutes / 60);
  if (h < 24) return `${h}h ${String(minutes % 60).padStart(2, "0")}m ago`;
  return `${Math.floor(h / 24)}d ${h % 24}h ago`;
}

function clockIst(iso: string | null | undefined) {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Kolkata"
  });
}

function num(v: number | null | undefined, suffix = "") {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v}${suffix}`;
}

function formatBytes(bytes: number | null | undefined) {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function DsNetworkHealthView({ initial }: { initial: NetworkHealthDashboardPayload }) {
  const [payload, setPayload] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedCode, setSelectedCode] = useState<string | null>(
    () => initial.stores.find((st) => st.snapshot)?.stationCode ?? initial.stores[0]?.stationCode ?? null
  );
  const [detailTab, setDetailTab] = useState<DetailTab>("overview");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [cityFilter, setCityFilter] = useState<string>("");

  // Device table filters
  const [deviceCatFilter, setDeviceCatFilter] = useState<string>("");
  const [deviceSearch, setDeviceSearch] = useState<string>("");
  const [onlyLiveDevices, setOnlyLiveDevices] = useState(true);

  // Store history state
  const [historyByStore, setHistoryByStore] = useState<Record<string, NetworkHistoryRow[]>>({});
  const [historyLoading, setHistoryLoading] = useState(false);

  // Tag device form state
  const [tagDraft, setTagDraft] = useState<{
    stationCode: string;
    mac: string;
    hostnamePrefix: string;
    category: DeviceCategory;
    label: string;
  }>({
    stationCode: "",
    mac: "",
    hostnamePrefix: "",
    category: "infrastructure",
    label: ""
  });
  const [tagSaving, setTagSaving] = useState(false);

  const inFlight = useRef<AbortController | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);

  const refresh = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(true);
    try {
      const res = await fetch("/api/dark-store/network-health", {
        cache: "no-store",
        signal: controller.signal
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String((body as { error?: string }).error ?? "Refresh failed"));
      setPayload(body as NetworkHealthDashboardPayload);
      setError(null);
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      if (inFlight.current === controller) setPending(false);
    }
  }, []);

  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, REFRESH_MS);
    return () => {
      clearInterval(id);
      inFlight.current?.abort();
    };
  }, [refresh]);

  const query = search.trim().toLowerCase();

  // Base search-filtered stores (search context applies before deriving filter options)
  const searchMatched = useMemo(() => {
    if (!query) return payload.stores;
    return payload.stores.filter(
      (st) =>
        st.stationCode.toLowerCase().includes(query) ||
        st.stationName.toLowerCase().includes(query) ||
        (st.city ?? "").toLowerCase().includes(query) ||
        (st.routerSerial ?? "").toLowerCase().includes(query)
    );
  }, [payload.stores, query]);

  // Data-dependent filter options (exclude own dimension, apply all other active filters, preserve zero-match)
  const statusOptions = useMemo(() => {
    const pool = searchMatched.filter((st) => !cityFilter || (st.city ?? "") === cityFilter);
    const present = new Set<string>(pool.map((st) => st.status));
    if (statusFilter) present.add(statusFilter);
    const order: NetworkStatus[] = ["critical", "warning", "offline", "healthy"];
    return order.filter((k) => present.has(k));
  }, [searchMatched, cityFilter, statusFilter]);

  const cityOptions = useMemo(() => {
    const pool = searchMatched.filter((st) => !statusFilter || st.status === statusFilter);
    const present = new Set<string>(pool.map((st) => st.city).filter((c): c is string => Boolean(c)));
    if (cityFilter) present.add(cityFilter);
    return [...present].sort((a, b) => a.localeCompare(b));
  }, [searchMatched, statusFilter, cityFilter]);

  const visibleStores = useMemo(
    () =>
      searchMatched.filter(
        (st) =>
          (!statusFilter || st.status === statusFilter) &&
          (!cityFilter || (st.city ?? "") === cityFilter)
      ),
    [searchMatched, statusFilter, cityFilter]
  );

  const reportingStores = useMemo(
    () => visibleStores.filter((st) => st.status !== "offline"),
    [visibleStores]
  );
  const offlineStores = useMemo(
    () => visibleStores.filter((st) => st.status === "offline"),
    [visibleStores]
  );

  const selectedStore: NetworkStoreRow | null = useMemo(() => {
    if (!selectedCode) return visibleStores[0] ?? null;
    return visibleStores.find((st) => st.stationCode === selectedCode) ?? visibleStores[0] ?? null;
  }, [visibleStores, selectedCode]);

  // Load history when opening Speed/History tab for a store
  useEffect(() => {
    if (detailTab !== "speed" || !selectedStore?.stationCode) return;
    const code = selectedStore.stationCode;
    let cancelled = false;
    setHistoryLoading(true);
    fetch(`/api/dark-store/network-health?station=${encodeURIComponent(code)}&limit=24`, {
      cache: "no-store"
    })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data?.history)) {
          setHistoryByStore((prev) => ({ ...prev, [code]: data.history as NetworkHistoryRow[] }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [detailTab, selectedStore?.stationCode]);

  function openStore(code: string) {
    setSelectedCode(code);
    setNotice(null);
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 960px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  }

  function startTaggingDevice(d: NetworkDeviceEntry, storeCode: string) {
    setTagDraft({
      stationCode: storeCode,
      mac: d.mac,
      hostnamePrefix: "",
      category: d.category === "unknown" || d.category === "personal_device" ? "infrastructure" : d.category,
      label: d.hostname ? `${d.hostname} (${storeCode})` : `Store Device (${storeCode})`
    });
    setDetailTab("tags");
    setNotice(null);
  }

  async function handleSaveTag(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStore) return;
    setTagSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/dark-store/network-health/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stationCode: tagDraft.stationCode || selectedStore.stationCode,
          mac: tagDraft.mac.trim() || null,
          hostnamePrefix: tagDraft.hostnamePrefix.trim() || null,
          category: tagDraft.category,
          label: tagDraft.label.trim()
        })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String((body as { error?: string }).error ?? "Unable to save device tag."));
      const newTag = (body as { tag: StoreDeviceTagRow }).tag;
      setPayload((prev) => ({ ...prev, tags: [newTag, ...prev.tags] }));
      setTagDraft({
        stationCode: selectedStore.stationCode,
        mac: "",
        hostnamePrefix: "",
        category: "infrastructure",
        label: ""
      });
      setNotice(`Tagged "${newTag.label}" to ${newTag.stationCode || "all stores"}. Takes effect on the next 5-min check.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to save tag.");
    } finally {
      setTagSaving(false);
    }
  }

  async function handleDeleteTag(id: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/dark-store/network-health/devices?id=${encodeURIComponent(id)}`, {
        method: "DELETE"
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String((body as { error?: string }).error ?? "Unable to remove tag."));
      setPayload((prev) => ({ ...prev, tags: prev.tags.filter((t) => t.id !== id) }));
      setNotice("Device tag removed.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to remove tag.");
    }
  }

  // Device table data-dependent category options for selected store
  const devQuery = deviceSearch.trim().toLowerCase();
  const selectedDevicesSearchPool = useMemo(() => {
    const all = selectedStore?.snapshot?.inventory?.devices ?? [];
    return all.filter((d) => {
      if (onlyLiveDevices && !d.isLiveNow) return false;
      if (!devQuery) return true;
      return (
        (d.hostname ?? "").toLowerCase().includes(devQuery) ||
        d.ip.toLowerCase().includes(devQuery) ||
        d.mac.toLowerCase().includes(devQuery)
      );
    });
  }, [selectedStore, onlyLiveDevices, devQuery]);

  const deviceCatOptions = useMemo(() => {
    const present = new Set<string>(selectedDevicesSearchPool.map((d) => d.category));
    if (deviceCatFilter) present.add(deviceCatFilter);
    const order: DeviceCategory[] = ["personal_device", "unknown", "work_scanner", "infrastructure"];
    return order.filter((k) => present.has(k));
  }, [selectedDevicesSearchPool, deviceCatFilter]);

  const visibleDevices = useMemo(
    () => selectedDevicesSearchPool.filter((d) => !deviceCatFilter || d.category === deviceCatFilter),
    [selectedDevicesSearchPool, deviceCatFilter]
  );

  const selectedStoreTags = useMemo(() => {
    if (!selectedStore) return [];
    return payload.tags.filter(
      (t) => t.stationCode === null || t.stationCode === selectedStore.stationCode
    );
  }, [payload.tags, selectedStore]);

  const missingData = payload.alerts.missingDataStores;
  const degradedAgents = payload.alerts.degradedAgentStores;

  return (
    <div className={s.report}>
      {/* Prominent Missing-Data / Offline Store Alert Banner */}
      {missingData.length > 0 ? (
        <div className={s.alertBanner} role="alert">
          <div className={s.alertBannerHead}>
            <WifiOff size={16} aria-hidden />
            <strong>
              {missingData.length} dark store{missingData.length === 1 ? "" : "s"} not sending load balancer telemetry
            </strong>
          </div>
          <p className={s.alertBannerText}>
            No data received within the last {payload.staleAfterMinutes} minutes — check store internet, router power, or installed PC scheduler:{" "}
            {missingData.slice(0, 8).map((m, idx) => (
              <span key={m.stationCode}>
                {idx > 0 ? ", " : ""}
                <button type="button" className={s.inlineStoreBtn} onClick={() => openStore(m.stationCode)}>
                  {m.stationCode} ({m.lastCheckedAt ? `silent ${ageLabel(m.ageMinutes)}` : "never reported"})
                </button>
              </span>
            ))}
            {missingData.length > 8 ? ` +${missingData.length - 8} more` : ""}
          </p>
        </div>
      ) : null}

      {/* Degraded Multi-PC Redundancy Warning */}
      {degradedAgents.length > 0 ? (
        <div className={s.warnBanner} role="status">
          <AlertTriangle size={15} aria-hidden />
          <span>
            <strong>Redundancy degraded:</strong>{" "}
            {degradedAgents
              .map((d) => `${d.stationCode} (${d.onlineAgents}/${d.totalAgents} PCs online — offline: ${d.offlineAgents.join(", ")})`)
              .join(" · ")}
          </span>
        </div>
      ) : null}

      {/* KPI Strip */}
      <div className={s.totals}>
        <div className={s.total}>
          <span>Monitored stores</span>
          <strong>{payload.summary.totalStores}</strong>
          <em>{payload.summary.totalStores - payload.summary.offline} reporting live</em>
        </div>
        <div className={`${s.total} ${payload.summary.critical > 0 ? s.totalCrit : ""}`}>
          <span>Critical</span>
          <strong>{payload.summary.critical}</strong>
          <em>WAN down / severe issue</em>
        </div>
        <div className={`${s.total} ${payload.summary.warning > 0 ? s.totalWarn : ""}`}>
          <span>Warning</span>
          <strong>{payload.summary.warning}</strong>
          <em>Failover / speed / pool</em>
        </div>
        <div className={s.total}>
          <span>Healthy</span>
          <strong>{payload.summary.healthy}</strong>
          <em>All checks green</em>
        </div>
        <div className={`${s.total} ${payload.summary.offline > 0 ? s.totalCrit : ""}`}>
          <span>No data / Offline</span>
          <strong>{payload.summary.offline}</strong>
          <em>&gt;{payload.staleAfterMinutes}m silent ({payload.summary.neverReported} new)</em>
        </div>
        <div className={`${s.total} ${payload.summary.flaggedDeviceStores > 0 ? s.totalWarn : ""}`}>
          <span>HC+15 device flags</span>
          <strong>{payload.summary.flaggedDeviceStores}</strong>
          <em>Excess devices on Wi-Fi</em>
        </div>
      </div>

      {/* Filter & Refresh Toolbar */}
      <div className={s.toolbar}>
        <div className={s.filters}>
          <input
            type="search"
            className={s.searchInput}
            placeholder="Search store code, name, city, or router S/N..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search stores"
          />
          <select
            className={s.select}
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="">All statuses</option>
            {statusOptions.map((st) => (
              <option key={st} value={st}>
                {STATUS_LABEL[st]}
              </option>
            ))}
          </select>
          <select
            className={s.select}
            value={cityFilter}
            onChange={(e) => setCityFilter(e.target.value)}
            aria-label="Filter by city"
          >
            <option value="">All cities</option>
            {cityOptions.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {(search || statusFilter || cityFilter) && (
            <button
              type="button"
              className={s.clearBtn}
              onClick={() => {
                setSearch("");
                setStatusFilter("");
                setCityFilter("");
              }}
            >
              Reset
            </button>
          )}
        </div>
        <div className={s.refreshMeta}>
          <span className={s.muted}>Updated {clockIst(payload.generatedAt)} IST</span>
          <button type="button" className={s.refresh} onClick={() => void refresh()} disabled={pending}>
            {pending ? <Loader2 size={14} className={s.spin} /> : <RefreshCw size={14} />}
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <div className={s.errorBanner} role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className={s.noticeBanner} role="status">
          <CheckCircle2 size={14} /> {notice}
        </div>
      ) : null}

      {/* Master-Detail Split Layout (matches IRT UX) */}
      <div className={s.layout}>
        {/* Left Sticky Store Rail */}
        <aside className={s.rail} aria-label="Dark stores">
          {reportingStores.map((st) => {
            const snap = st.snapshot;
            const wans = (snap?.router.network?.wans ?? []).filter(
              (w) => w.mode && w.mode.toUpperCase() !== "DISABLE"
            );
            const wanUp = wans.filter((w) => w.state === "UP").length;
            const dc = st.evaluation?.deviceCompliance;
            const active = selectedStore?.stationCode === st.stationCode;

            return (
              <button
                key={st.stationCode}
                type="button"
                aria-pressed={active}
                className={`${s.storeBtn} ${active ? s.storeBtnOn : ""}`}
                onClick={() => openStore(st.stationCode)}
              >
                <span className={s.storeTop}>
                  <strong>{st.stationCode}</strong>
                  <span className={`${s.miniPill} ${s[`pill_${st.status}`]}`}>
                    {st.score != null ? `${st.score}` : STATUS_LABEL[st.status]}
                  </span>
                </span>
                <span className={s.storeMeta}>
                  {[st.city || st.stationName, ageLabel(st.ageMinutes)].filter(Boolean).join(" · ")}
                </span>
                <span className={s.storeStats}>
                  <b className={wanUp < wans.length || !snap?.router.reachable ? s.badText : s.goodText}>
                    {!snap?.router.reachable
                      ? "Router down"
                      : wans.length > 0
                        ? `${wanUp}/${wans.length} WAN`
                        : "GW UP"}
                  </b>
                  <b>
                    {snap?.speedTest?.downloadMbps != null ? `${snap.speedTest.downloadMbps}M` : "—"}
                  </b>
                  <b className={dc && (dc.overBy > 0 || dc.personalOverBy > 0) ? s.warnText : ""}>
                    {dc?.allowedLimit != null ? `${dc.countedDevices}/${dc.allowedLimit} dev` : `${dc?.liveNonInfra ?? 0} dev`}
                  </b>
                  {st.totalAgentCount > 0 ? (
                    <b className={st.onlineAgentCount < st.totalAgentCount ? s.warnText : s.muted}>
                      {st.onlineAgentCount}/{st.totalAgentCount} PC
                    </b>
                  ) : null}
                </span>
              </button>
            );
          })}

          {offlineStores.length > 0 ? (
            <div className={s.waitingBox}>
              <span className={s.waitingTitle}>No data / Offline ({offlineStores.length})</span>
              <div className={s.waitingList}>
                {offlineStores.map((st) => (
                  <button
                    key={st.stationCode}
                    type="button"
                    className={`${s.waitingBtn} ${selectedStore?.stationCode === st.stationCode ? s.waitingBtnOn : ""}`}
                    onClick={() => openStore(st.stationCode)}
                  >
                    <strong>{st.stationCode}</strong>
                    <span>{st.checkedAt ? ageLabel(st.ageMinutes) : "Not installed"}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {visibleStores.length === 0 ? (
            <div className={s.emptyRail}>No dark stores match your filters.</div>
          ) : null}
        </aside>

        {/* Right Detailed Store Workspace */}
        <section ref={detailRef} className={s.detail} aria-live="polite">
          {!selectedStore ? (
            <div className={s.emptyPanel}>Select a dark store to inspect its load balancer, speed, and connected devices.</div>
          ) : (
            <>
              {/* Store Header */}
              <div className={s.detailHeader}>
                <div>
                  <h2 className={s.detailTitle}>
                    <Router size={18} />
                    {selectedStore.stationCode} — {selectedStore.stationName}
                    {selectedStore.city ? <span className={s.cityChip}>{selectedStore.city}</span> : null}
                  </h2>
                  <p className={s.sub}>
                    {selectedStore.snapshot
                      ? `Router ${selectedStore.snapshot.router.system?.model ?? "Generic Router"}${selectedStore.snapshot.router.system?.softwareVersion ? ` · FW ${selectedStore.snapshot.router.system.softwareVersion}` : ""}${selectedStore.routerSerial ? ` · S/N ${selectedStore.routerSerial}` : ""}${selectedStore.snapshot.router.system?.uptimeText ? ` · Uptime ${selectedStore.snapshot.router.system.uptimeText}` : ""} · Last check ${clockIst(selectedStore.checkedAt)} IST`
                      : "No telemetry received from this store yet. Install the Dark Store Network Monitor zip on 1–3 store PCs to begin live monitoring."}
                  </p>
                </div>
                <span className={`${s.pill} ${s[`pill_${selectedStore.status}`]}`}>
                  {selectedStore.status === "critical" && <ShieldAlert size={13} />}
                  {selectedStore.status === "warning" && <AlertTriangle size={13} />}
                  {selectedStore.status === "healthy" && <CheckCircle2 size={13} />}
                  {selectedStore.status === "offline" && <WifiOff size={13} />}
                  {STATUS_LABEL[selectedStore.status]}
                  {selectedStore.score != null ? ` · ${selectedStore.score}/100` : ""}
                </span>
              </div>

              {/* Multi-PC Redundancy Strip */}
              {selectedStore.agents.length > 0 ? (
                <div className={s.agentStrip}>
                  <span className={s.agentStripLabel}>
                    <HardDrive size={13} /> Reporting PCs ({selectedStore.onlineAgentCount}/{selectedStore.totalAgentCount} online):
                  </span>
                  <div className={s.agentChips}>
                    {selectedStore.agents.map((a) => (
                      <span
                        key={a.agentId}
                        className={`${s.agentChip} ${a.online ? (a.routerReachable ? s.agentOk : s.agentWarn) : s.agentDown}`}
                        title={`IP: ${a.agentIp ?? "—"} · Last seen: ${clockIst(a.lastSeenAt)} IST${a.lastError ? ` · Error: ${a.lastError}` : ""}`}
                      >
                        <span className={s.dot} />
                        <strong>{a.agentId}</strong>
                        <span>{a.agentIp ?? ""}</span>
                        <em>{a.online ? (a.routerReachable ? ageLabel(a.ageMinutes) : "router err") : `offline ${ageLabel(a.ageMinutes)}`}</em>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Sub-Navigation Tabs */}
              <div className={s.subTabs} role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === "overview"}
                  className={`${s.subTab} ${detailTab === "overview" ? s.subTabOn : ""}`}
                  onClick={() => setDetailTab("overview")}
                >
                  <Router size={13} /> Load Balancer &amp; WAN
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === "speed"}
                  className={`${s.subTab} ${detailTab === "speed" ? s.subTabOn : ""}`}
                  onClick={() => setDetailTab("speed")}
                >
                  <Gauge size={13} /> Speed, Load Test &amp; History
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === "devices"}
                  className={`${s.subTab} ${detailTab === "devices" ? s.subTabOn : ""}`}
                  onClick={() => setDetailTab("devices")}
                >
                  <Wifi size={13} /> Connected Devices &amp; HC+15
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailTab === "tags"}
                  className={`${s.subTab} ${detailTab === "tags" ? s.subTabOn : ""}`}
                  onClick={() => {
                    setTagDraft((prev) => ({ ...prev, stationCode: selectedStore.stationCode }));
                    setDetailTab("tags");
                  }}
                >
                  <Tag size={13} /> Store Device Tags ({selectedStoreTags.length})
                </button>
              </div>

              {/* TAB 1: LOAD BALANCER & WAN */}
              {detailTab === "overview" ? (
                !selectedStore.snapshot || !selectedStore.evaluation ? (
                  <div className={s.emptyPanel}>
                    Waiting for first heartbeat from <strong>{selectedStore.stationCode}</strong>. Run <code>1-SETUP-STORE.bat</code> on one or more store PCs.
                  </div>
                ) : (
                  <div className={s.tabBody}>
                    {/* Active Issues */}
                    <div className={s.card}>
                      <h3 className={s.cardTitle}>
                        <Activity size={14} /> Active Integrity Issues ({selectedStore.evaluation.issues.length})
                      </h3>
                      {selectedStore.evaluation.issues.length === 0 ? (
                        <p className={s.goodText}>All load balancer, WAN, speed, and device checks are clean.</p>
                      ) : (
                        <ul className={s.issueList}>
                          {selectedStore.evaluation.issues.map((iss, idx) => (
                            <li key={`${iss.code}-${idx}`} className={`${s.issueItem} ${s[`sev_${iss.severity}`]}`}>
                              <div className={s.issueHead}>
                                <strong>{iss.title}</strong>
                                {iss.metric ? <span className={s.metricTag}>{iss.metric}</span> : null}
                              </div>
                              <p>{iss.detail}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {/* WAN Links + Router Config */}
                    <div className={s.twoCol}>
                      <div className={s.card}>
                        <h3 className={s.cardTitle}>WAN Links &amp; Failover Status</h3>
                        <div className={s.tableWrap}>
                          <table className={s.table}>
                            <thead>
                              <tr>
                                <th>Link</th>
                                <th>State</th>
                                <th>Mode</th>
                                <th>IP / Gateway</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(selectedStore.snapshot.router.network?.wans ?? []).length === 0 ? (
                                <tr>
                                  <td colSpan={4} className={s.emptyCell}>
                                    Generic router mode ({selectedStore.snapshot.router.system?.model ?? "non-NJ1600G"}) — Gateway is{" "}
                                    <strong>{selectedStore.snapshot.router.reachable ? "UP" : "DOWN"}</strong>. Speed, bufferbloat, ping, DNS, and ARP device audit are active.
                                  </td>
                                </tr>
                              ) : (
                                (selectedStore.snapshot.router.network?.wans ?? []).map((w) => (
                                  <tr key={w.name}>
                                    <td><strong>{w.name}</strong></td>
                                    <td>
                                      <span className={w.state === "UP" ? s.wanUp : s.wanDown}>{w.state}</span>
                                    </td>
                                    <td>{w.mode || "—"}</td>
                                    <td className={s.mono}>
                                      {w.ip || "—"} {w.gateway ? `→ ${w.gateway}` : ""}
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className={s.card}>
                        <h3 className={s.cardTitle}><Cpu size={14} /> Router System &amp; Load Balance Config</h3>
                        <dl className={s.kvList}>
                          <div>
                            <dt>Active Default Gateway</dt>
                            <dd className={s.mono}>{selectedStore.snapshot.router.network?.defaultGateway?.raw ?? "—"}</dd>
                          </div>
                          <div>
                            <dt>Load Balance Method</dt>
                            <dd className={selectedStore.snapshot.router.loadBalance?.method === "failover" ? s.warnText : s.goodText}>
                              {selectedStore.snapshot.router.loadBalance?.method === "balance"
                                ? "Load Balance + Failover"
                                : selectedStore.snapshot.router.loadBalance?.method === "failover"
                                  ? "Failover Only (misconfigured)"
                                  : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt>Link Check Interval</dt>
                            <dd>{num(selectedStore.snapshot.router.loadBalance?.checkIntervalSec, " sec")}</dd>
                          </div>
                          <div>
                            <dt>Router RAM</dt>
                            <dd>
                              {selectedStore.snapshot.router.statistics?.memoryUsedPct != null
                                ? `${selectedStore.snapshot.router.statistics.memoryUsedPct}% used (${selectedStore.snapshot.router.statistics.memoryFreeKb ?? "?"} kB free)`
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt>Support License</dt>
                            <dd>
                              {selectedStore.snapshot.router.system?.supportLicenseValidTill ?? "—"}
                              {selectedStore.snapshot.router.system?.supportLicenseDaysLeft != null
                                ? ` (${selectedStore.snapshot.router.system.supportLicenseDaysLeft}d left)`
                                : ""}
                            </dd>
                          </div>
                          <div>
                            <dt>DHCP Pool &amp; Lease</dt>
                            <dd>
                              {selectedStore.snapshot.router.lanConfig?.dhcpStart
                                ? `${selectedStore.snapshot.router.lanConfig.dhcpStart}–${selectedStore.snapshot.router.lanConfig.dhcpEnd} (${selectedStore.snapshot.router.lanConfig.dhcpPoolSize} IPs, ${Math.round((selectedStore.snapshot.router.lanConfig.dhcpLeaseSec ?? 0) / 3600)}h)`
                                : "—"}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    </div>

                    {/* Ethernet Ports + Interface Bandwidth & Traffic */}
                    <div className={s.twoCol}>
                      <div className={s.card}>
                        <h3 className={s.cardTitle}>Ethernet Port Negotiation</h3>
                        <div className={s.tableWrap}>
                          <table className={s.table}>
                            <thead>
                              <tr>
                                <th>Port</th>
                                <th>Link</th>
                                <th>Speed / Duplex</th>
                                <th>MAC</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(selectedStore.snapshot.router.network?.ports ?? []).length === 0 ? (
                                <tr>
                                  <td colSpan={4} className={s.emptyCell}>
                                    Port-level telemetry is available on supported load balancers (e.g. NJ1600G).
                                  </td>
                                </tr>
                              ) : (
                                (selectedStore.snapshot.router.network?.ports ?? []).map((p) => (
                                  <tr key={`${p.index}-${p.name}`}>
                                    <td><strong>{p.name}</strong></td>
                                    <td>
                                      <span className={p.linkUp ? s.wanUp : s.lbTag}>{p.linkUp ? "UP" : "Empty"}</span>
                                    </td>
                                    <td className={p.linkUp && p.speedMbps && p.speedMbps < 1000 ? s.warnText : ""}>
                                      {p.linkUp ? `${p.speedMbps ?? "?"} Mbps / ${p.duplex ?? "?"}` : "—"}
                                    </td>
                                    <td className={s.mono}>{p.mac ?? "—"}</td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className={s.card}>
                        <h3 className={s.cardTitle}>Interface Traffic &amp; Syslog Summary</h3>
                        {(selectedStore.snapshot.router.statistics?.interfaces ?? []).length > 0 ? (
                          <div className={s.tableWrap}>
                            <table className={s.table}>
                              <thead>
                                <tr>
                                  <th>Interface</th>
                                  <th>RX Total</th>
                                  <th>TX Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(selectedStore.snapshot.router.statistics?.interfaces ?? []).map((ifc) => (
                                  <tr key={ifc.name}>
                                    <td><strong>{ifc.name}</strong></td>
                                    <td>{formatBytes(ifc.rxBytes)}</td>
                                    <td>{formatBytes(ifc.txBytes)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : null}

                        {selectedStore.snapshot.router.graphs && Object.keys(selectedStore.snapshot.router.graphs).length > 0 ? (
                          <div className={s.graphChips}>
                            {Object.entries(selectedStore.snapshot.router.graphs).map(([iface, g]) => (
                              <div key={iface} className={s.graphChip}>
                                <strong>{iface}</strong>
                                <span>15m avg: {num(g.avg15mRxMbps, "M")}↓ / {num(g.avg15mTxMbps, "M")}↑</span>
                                <span>24h vol: {num(g.last24hTotalGb, " GB")}</span>
                              </div>
                            ))}
                          </div>
                        ) : null}

                        {selectedStore.snapshot.router.syslog ? (
                          <div className={s.syslogBox}>
                            <span>
                              Syslog: <strong>{selectedStore.snapshot.router.syslog.multiwanTriggers ?? 0}</strong> multiwan triggers ·{" "}
                              <strong>{selectedStore.snapshot.router.syslog.linkDownEvents ?? 0}</strong> Link-Down flaps ·{" "}
                              <strong>{selectedStore.snapshot.router.syslog.dhcpErrors ?? 0}</strong> DHCP errors
                            </span>
                            {(selectedStore.snapshot.router.syslog.recentEvents ?? []).slice(0, 3).map((ev, i) => (
                              <code key={i} className={s.syslogLine}>{ev}</code>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )
              ) : null}

              {/* TAB 2: SPEED, PING, LOAD TEST & HISTORY */}
              {detailTab === "speed" ? (
                <div className={s.tabBody}>
                  {selectedStore.snapshot ? (
                    <>
                      <div className={s.speedCards}>
                        <div className={s.card}>
                          <h3 className={s.cardTitle}>Internet Speed Test</h3>
                          <dl className={s.kvList}>
                            <div>
                              <dt>Download</dt>
                              <dd><strong>{num(selectedStore.snapshot.speedTest?.downloadMbps, " Mbps")}</strong></dd>
                            </div>
                            <div>
                              <dt>Upload</dt>
                              <dd><strong>{num(selectedStore.snapshot.speedTest?.uploadMbps, " Mbps")}</strong></dd>
                            </div>
                            <div>
                              <dt>TTFB</dt>
                              <dd>{num(selectedStore.snapshot.speedTest?.ttfbMs, " ms")}</dd>
                            </div>
                            <div>
                              <dt>Tested At</dt>
                              <dd>{clockIst(selectedStore.snapshot.speedTest?.testedAt)}</dd>
                            </div>
                          </dl>
                        </div>

                        <div className={s.card}>
                          <h3 className={s.cardTitle}>Concurrency Load &amp; Bufferbloat Test</h3>
                          <dl className={s.kvList}>
                            <div>
                              <dt>Streams Passed</dt>
                              <dd>
                                {selectedStore.snapshot.loadTest
                                  ? `${selectedStore.snapshot.loadTest.succeededStreams}/${selectedStore.snapshot.loadTest.concurrency} (${selectedStore.snapshot.loadTest.errorRatePct}% err)`
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Aggregate Throughput</dt>
                              <dd><strong>{num(selectedStore.snapshot.loadTest?.aggregateMbps, " Mbps")}</strong></dd>
                            </div>
                            <div>
                              <dt>Idle → Loaded Latency</dt>
                              <dd>
                                {selectedStore.snapshot.loadTest
                                  ? `${num(selectedStore.snapshot.loadTest.idleLatencyMs, "ms")} → ${num(selectedStore.snapshot.loadTest.loadedLatencyMs, "ms")}`
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Bufferbloat Delta</dt>
                              <dd className={(selectedStore.snapshot.loadTest?.bufferbloatMs ?? 0) >= 100 ? s.badText : s.goodText}>
                                {selectedStore.snapshot.loadTest?.bufferbloatMs != null
                                  ? `+${selectedStore.snapshot.loadTest.bufferbloatMs} ms`
                                  : "—"}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      </div>

                      <div className={s.twoCol}>
                        <div className={s.card}>
                          <h3 className={s.cardTitle}>Latency, Jitter &amp; Packet Loss Probes</h3>
                          <div className={s.tableWrap}>
                            <table className={s.table}>
                              <thead>
                                <tr>
                                  <th>Target</th>
                                  <th>Role</th>
                                  <th>Avg / Max</th>
                                  <th>Jitter</th>
                                  <th>Loss</th>
                                </tr>
                              </thead>
                              <tbody>
                                {selectedStore.snapshot.pings.length === 0 ? (
                                  <tr><td colSpan={5} className={s.emptyCell}>No ping probes recorded.</td></tr>
                                ) : (
                                  selectedStore.snapshot.pings.map((p) => (
                                    <tr key={`${p.label}-${p.target}`}>
                                      <td className={s.mono}>{p.target}</td>
                                      <td>{p.label ?? "—"}</td>
                                      <td>{p.reachable ? `${num(p.avgMs, "ms")} / ${num(p.maxMs, "ms")}` : "Unreachable"}</td>
                                      <td>{num(p.jitterMs, "ms")}</td>
                                      <td className={p.lossPct >= 2 ? s.badText : s.goodText}>{p.lossPct}%</td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className={s.card}>
                          <h3 className={s.cardTitle}>DNS Resolution Health</h3>
                          <div className={s.tableWrap}>
                            <table className={s.table}>
                              <thead>
                                <tr>
                                  <th>Host</th>
                                  <th>Status</th>
                                  <th>Resolved IP</th>
                                  <th>Latency</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(selectedStore.snapshot.dns?.probes ?? []).length === 0 ? (
                                  <tr><td colSpan={4} className={s.emptyCell}>No DNS probes recorded.</td></tr>
                                ) : (
                                  (selectedStore.snapshot.dns?.probes ?? []).map((d) => (
                                    <tr key={d.host}>
                                      <td className={s.mono}>{d.host}</td>
                                      <td><span className={d.ok ? s.wanUp : s.wanDown}>{d.ok ? "OK" : "FAIL"}</span></td>
                                      <td className={s.mono}>{d.resolvedIp ?? d.error ?? "—"}</td>
                                      <td>{num(d.latencyMs, " ms")}</td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </>
                  ) : null}

                  <div className={s.card}>
                    <h3 className={s.cardTitle}>
                      Recent Check History ({(historyByStore[selectedStore.stationCode] ?? []).length})
                      {historyLoading ? <Loader2 size={13} className={s.spin} /> : null}
                    </h3>
                    <div className={s.tableWrap}>
                      <table className={s.table}>
                        <thead>
                          <tr>
                            <th>Time (IST)</th>
                            <th>PC</th>
                            <th>Status</th>
                            <th>WANs</th>
                            <th>DL / UL</th>
                            <th>Ping / Load</th>
                            <th>Devices / Limit</th>
                            <th>Issues</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(historyByStore[selectedStore.stationCode] ?? []).length === 0 ? (
                            <tr>
                              <td colSpan={8} className={s.emptyCell}>
                                {historyLoading ? "Loading history..." : "No historical checks saved yet."}
                              </td>
                            </tr>
                          ) : (
                            (historyByStore[selectedStore.stationCode] ?? []).map((h, i) => (
                              <tr key={`${h.checkedAt}-${i}`}>
                                <td>{clockIst(h.checkedAt)}</td>
                                <td>{h.agentId ?? "—"}</td>
                                <td><span className={`${s.miniPill} ${s[`pill_${h.status}`]}`}>{h.score}</span></td>
                                <td>{h.wanUpCount}/{h.wanTotal}</td>
                                <td>{num(h.downloadMbps, "M")} / {num(h.uploadMbps, "M")}</td>
                                <td>{num(h.pingAvgMs, "ms")}{h.bufferbloatMs != null ? ` (+${h.bufferbloatMs}ms)` : ""}</td>
                                <td>{h.liveNonInfra} / {h.allowedLimit ?? "—"}</td>
                                <td className={s.sub}>{h.issueCodes.slice(0, 3).join(", ") || "Clean"}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* TAB 3: CONNECTED DEVICES & SHIFT HEADCOUNT (+5) */}
              {detailTab === "devices" ? (
                !selectedStore.snapshot?.inventory || !selectedStore.evaluation ? (
                  <div className={s.emptyPanel}>No connected device inventory received for {selectedStore.stationCode} yet.</div>
                ) : (
                  <div className={s.tabBody}>
                    <div className={s.twoCol}>
                      <div className={s.card}>
                        <h3 className={s.cardTitle}>Shift Headcount Compliance (HC + {selectedStore.evaluation.deviceCompliance.allowedBuffer})</h3>
                        <dl className={s.kvList}>
                          <div>
                            <dt>Working (Punched In) / Rostered On Shift</dt>
                            <dd>
                              {selectedStore.headcount
                                ? `${selectedStore.headcount.punchedInWorking} working · ${selectedStore.headcount.rosteredOnShift} rostered`
                                : "Unavailable"}
                            </dd>
                          </div>
                          <div>
                            <dt>Effective Shift Headcount → Allowed Limit</dt>
                            <dd>
                              <strong>
                                {selectedStore.evaluation.deviceCompliance.effectiveHeadcount ?? "—"} →{" "}
                                {selectedStore.evaluation.deviceCompliance.allowedLimit ?? "—"} devices
                              </strong>
                            </dd>
                          </div>
                          <div>
                            <dt>Live Non-Infra Devices ({selectedStore.snapshot.inventory.presenceMethod === "arp_verified" ? "ARP live" : "DHCP active"})</dt>
                            <dd className={selectedStore.evaluation.deviceCompliance.overBy > 0 ? s.badText : s.goodText}>
                              <strong>{selectedStore.evaluation.deviceCompliance.liveNonInfra}</strong>{" "}
                              ({selectedStore.evaluation.deviceCompliance.liveWorkScanners} scanners + {selectedStore.evaluation.deviceCompliance.livePersonal} phones + {selectedStore.evaluation.deviceCompliance.liveUnknown} unknown)
                            </dd>
                          </div>
                          <div>
                            <dt>Fixed Store Infrastructure (Excluded)</dt>
                            <dd>{selectedStore.evaluation.deviceCompliance.liveInfrastructure} devices</dd>
                          </div>
                        </dl>
                      </div>

                      <div className={s.card}>
                        <h3 className={s.cardTitle}>DHCP Pool Utilization</h3>
                        <dl className={s.kvList}>
                          <div>
                            <dt>Active Leases / Pool Size</dt>
                            <dd>
                              <strong>
                                {selectedStore.evaluation.dhcpUtilization.activeLeases} /{" "}
                                {selectedStore.evaluation.dhcpUtilization.poolSize ?? "—"}
                              </strong>{" "}
                              ({num(selectedStore.evaluation.dhcpUtilization.activePct, "%")})
                            </dd>
                          </div>
                          <div>
                            <dt>Expired Lease Rows in Table</dt>
                            <dd>{selectedStore.evaluation.dhcpUtilization.expiredLeases}</dd>
                          </div>
                          <div>
                            <dt>DHCP Lease Time</dt>
                            <dd>
                              {selectedStore.evaluation.dhcpUtilization.leaseSec != null
                                ? `${Math.round(selectedStore.evaluation.dhcpUtilization.leaseSec / 3600)} hours (${selectedStore.evaluation.dhcpUtilization.leaseSec}s)`
                                : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt>Randomized Private MACs (Live)</dt>
                            <dd>{selectedStore.snapshot.inventory.liveCounts.randomizedMacs}</dd>
                          </div>
                        </dl>
                      </div>
                    </div>

                    <div className={s.card}>
                      <div className={s.devicesBar}>
                        <h3 className={s.cardTitle}>
                          <Wifi size={14} /> Devices ({visibleDevices.length})
                        </h3>
                        <div className={s.filters}>
                          <input
                            type="search"
                            className={s.searchInput}
                            placeholder="Filter hostname, IP, or MAC..."
                            value={deviceSearch}
                            onChange={(e) => setDeviceSearch(e.target.value)}
                          />
                          <select
                            className={s.select}
                            value={deviceCatFilter}
                            onChange={(e) => setDeviceCatFilter(e.target.value)}
                            aria-label="Filter devices by category"
                          >
                            <option value="">All categories</option>
                            {deviceCatOptions.map((c) => (
                              <option key={c} value={c}>
                                {CATEGORY_LABEL[c]}
                              </option>
                            ))}
                          </select>
                          <label className={s.checkboxLabel}>
                            <input
                              type="checkbox"
                              checked={onlyLiveDevices}
                              onChange={(e) => setOnlyLiveDevices(e.target.checked)}
                            />
                            Live online only
                          </label>
                        </div>
                      </div>

                      <div className={s.tableWrap}>
                        <table className={s.table}>
                          <thead>
                            <tr>
                              <th>Hostname</th>
                              <th>Category</th>
                              <th>IP Address</th>
                              <th>MAC Address</th>
                              <th>Status</th>
                              <th>Lease</th>
                              <th>Store Tag</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleDevices.length === 0 ? (
                              <tr>
                                <td colSpan={7} className={s.emptyCell}>No devices match the current filter.</td>
                              </tr>
                            ) : (
                              visibleDevices.map((d) => (
                                <tr key={`${d.mac}-${d.ip}`}>
                                  <td>
                                    <strong>{d.hostname || "(No hostname)"}</strong>
                                    {d.isRandomizedMac ? <span className={s.randBadge}>RandMAC</span> : null}
                                    {d.vendorHint ? <div className={s.sub}>{d.vendorHint}</div> : null}
                                  </td>
                                  <td>
                                    <span className={`${s.catBadge} ${s[`cat_${d.category}`]}`}>
                                      {CATEGORY_LABEL[d.category]}
                                    </span>
                                  </td>
                                  <td className={s.mono}>{d.ip}</td>
                                  <td className={s.mono}>{d.mac}</td>
                                  <td>{d.isLiveNow ? (d.inArp ? "Online (ARP)" : "Active lease") : "Offline"}</td>
                                  <td>{d.activeLease ? d.expiresIn || "Active" : "Expired"}</td>
                                  <td>
                                    <button
                                      type="button"
                                      className={s.tagRowBtn}
                                      onClick={() => startTaggingDevice(d, selectedStore.stationCode)}
                                    >
                                      <Tag size={11} /> Tag
                                    </button>
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>
                )
              ) : null}

              {/* TAB 4: STORE DEVICE TAGS / ALLOWLIST */}
              {detailTab === "tags" ? (
                <div className={s.tabBody}>
                  <div className={s.card}>
                    <h3 className={s.cardTitle}><Plus size={14} /> Tag a Device to {selectedStore.stationCode}</h3>
                    <p className={s.sub} style={{ marginBottom: 10 }}>
                      Tag printers, biometric terminals, cameras, store PCs, scanners, or manager devices to{" "}
                      <strong>{selectedStore.stationCode}</strong> so they are classified accurately and excluded from unauthorized phone alerts.
                    </p>
                    <form className={s.tagForm} onSubmit={(e) => void handleSaveTag(e)}>
                      <input
                        type="text"
                        className={s.searchInput}
                        placeholder="Label (e.g. Thermal Printer 1, CCTV NVR)"
                        value={tagDraft.label}
                        onChange={(e) => setTagDraft((p) => ({ ...p, label: e.target.value }))}
                        required
                      />
                      <input
                        type="text"
                        className={s.searchInput}
                        placeholder="MAC (AA:BB:CC:DD:EE:FF)"
                        value={tagDraft.mac}
                        onChange={(e) => setTagDraft((p) => ({ ...p, mac: e.target.value }))}
                      />
                      <input
                        type="text"
                        className={s.searchInput}
                        placeholder="OR Hostname prefix (e.g. Zebra-)"
                        value={tagDraft.hostnamePrefix}
                        onChange={(e) => setTagDraft((p) => ({ ...p, hostnamePrefix: e.target.value }))}
                      />
                      <select
                        className={s.select}
                        value={tagDraft.category}
                        onChange={(e) => setTagDraft((p) => ({ ...p, category: e.target.value as DeviceCategory }))}
                      >
                        <option value="infrastructure">Infrastructure (excluded from HC+15)</option>
                        <option value="work_scanner">Work scanner</option>
                        <option value="personal_device">Personal device</option>
                      </select>
                      <button type="submit" className={s.saveBtn} disabled={tagSaving}>
                        {tagSaving ? <Loader2 size={13} className={s.spin} /> : <Plus size={13} />}
                        Save Tag
                      </button>
                    </form>
                  </div>

                  <div className={s.card}>
                    <h3 className={s.cardTitle}>Tagged Devices for {selectedStore.stationCode} ({selectedStoreTags.length})</h3>
                    <div className={s.tableWrap}>
                      <table className={s.table}>
                        <thead>
                          <tr>
                            <th>Label</th>
                            <th>Store Scope</th>
                            <th>Category</th>
                            <th>MAC / Hostname Prefix</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedStoreTags.length === 0 ? (
                            <tr>
                              <td colSpan={5} className={s.emptyCell}>No custom device tags added for this store yet.</td>
                            </tr>
                          ) : (
                            selectedStoreTags.map((t) => (
                              <tr key={t.id}>
                                <td><strong>{t.label}</strong></td>
                                <td>{t.stationCode ?? "All stores"}</td>
                                <td>
                                  <span className={`${s.catBadge} ${s[`cat_${t.category}`]}`}>
                                    {CATEGORY_LABEL[t.category]}
                                  </span>
                                </td>
                                <td className={s.mono}>{t.mac || `prefix:${t.hostnamePrefix}`}</td>
                                <td>
                                  <button
                                    type="button"
                                    className={s.delBtn}
                                    onClick={() => void handleDeleteTag(t.id)}
                                    title="Remove tag"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
