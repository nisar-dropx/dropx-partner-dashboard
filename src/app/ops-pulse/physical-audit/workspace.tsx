"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Barcode,
  CheckCircle2,
  AlertTriangle,
  Camera,
  History,
  RefreshCw,
  Download,
  FileSpreadsheet,
  ChevronDown,
  WifiOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  stockSummary,
  validScannerBurst,
  validScannerTerminator,
  auditCustodyGroups,
  auditCustodyReconciliation,
  type StockItem,
  type StockCapture,
} from "@/lib/ops-pulse/physical-audit-policy";
import type { EddStationOption } from "@/lib/ops-pulse/edd-stations";
import styles from "./workspace.module.css";
import { PhysicalAuditReports } from "./reports";
import { TrackingDetailModal } from "@/components/tracking-detail-modal";
import { custodyExportRows } from "@/lib/ops-pulse/physical-audit-custody-export";
import { auditScanFeedback, auditPaymentLabel, auditFeedbackWithLookup, mergeAuditLookup, type AuditScanFeedback, type AuditScanTone } from "@/lib/ops-pulse/audit-scan-feedback";
import { auditCustodyEvidence, auditEvidenceMatches } from "@/lib/ops-pulse/physical-audit-custody-evidence";
import { useScanSounds } from "./use-scan-sounds";
type AuditView = {
  audit: any;
  events: any[];
  items: StockItem[];
  canEdit: boolean;
  blind: boolean;
  canExport: boolean;
  custody: StockItem[];
  custodyCapturedAt?: string;
  mail?: any;
};
type Queued = {
  id: string;
  eventId: string;
  tid: string;
  gaps: number[];
  device: string;
  scannedAt?: string;
};
const endpoint = "/api/ops-pulse/physical-audit";
const when = (v: string) =>
  v
    ? new Date(v).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "Not supplied";
const money = (n: number | null) =>
  n === null
    ? "Value unavailable"
    : new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 2,
      }).format(n);
async function api(body: unknown) {
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(["scan", "scan-batch"].includes(String((body as any)?.action)) ? 20000 : 180000),
  });
  const d = await r.json();
  if (!r.ok) {
    const e = new Error(d.error || "Request failed") as Error & {
      preflight?: StockCapture;
    };
    e.preflight = d.preflight;
    throw e;
  }
  return d;
}

export function PhysicalAuditWorkspace({
  stations,
  readOnly,
  initialAuditId,
  resumeScope,
  onCompleted,
  onQueueChange,
}: {
  stations: EddStationOption[];
  readOnly: boolean;
  initialAuditId?: string;
  resumeScope?: string;
  onCompleted?: (id: string) => void;
  onQueueChange?: (count: number) => void;
}) {
  const sound = useScanSounds();
  const [recentScans, setRecentScans] = useState<(AuditScanFeedback & { tid: string; savedAt: string; auditId: string; eventId: string; pending?: boolean })[]>([]);
  const [scanFocus, setScanFocus] = useState(false);
  const [scanDetail, setScanDetail] = useState<string | null>(null);
  const [scanFacts, setScanFacts] = useState<Record<string, { state: "loading" | "ready" | "unavailable"; data?: any }>>({});
  const [station, setStation] = useState(stations[0]?.code || ""),
    [view, setView] = useState<AuditView | null>(null),
    [history, setHistory] = useState<any[]>([]);
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [preflight, setPreflight] = useState<StockCapture | null>(null),
    [preflightFull, setPreflightFull] = useState(false);
  const preflightTicket = useRef<string | null>(null);
  const [query, setQuery] = useState(""),
    [statuses, setStatuses] = useState<string[]>([]),
    [page, setPage] = useState(1),
    [expanded, setExpanded] = useState("");
  const [showHistory, setShowHistory] = useState(false),
    [showPhoto, setShowPhoto] = useState(false),
    [showClose, setShowClose] = useState(false),
    [queueCount, setQueueCount] = useState(0);
  const [scanReady, setScanReady] = useState(true),
    [photo, setPhoto] = useState<File | null>(null),
    [photoNote, setPhotoNote] = useState(""),
    [remarks, setRemarks] = useState("");
  const [showImport, setShowImport] = useState(false),
    [importPreview, setImportPreview] = useState<string[]>([]),
    [importFile, setImportFile] = useState<File | null>(null),
    [importing, setImporting] = useState(false),
    [importResult, setImportResult] = useState("");
  const [scannerFocused, setScannerFocused] = useState(false);
  const [notify, setNotify] = useState(false),
    [acknowledgeCustody, setAcknowledgeCustody] = useState(false),
    [detailed, setDetailed] = useState(false),
    [exporting, setExporting] = useState(""),
    [facts, setFacts] = useState<Record<string, any>>({}),
    [ages, setAges] = useState<string[]>([]);
  const exportAbort = useRef<AbortController | null>(null);
  const queue = useRef<Queued[]>([]),
    pumping = useRef(false),
    live = useRef(view),
    device = useRef(""),
    scanZone = useRef<HTMLDivElement>(null);
  live.current = view;
  const rememberAudit = (data: AuditView) => {
    const url=new URL(window.location.href);
    url.searchParams.set("audit",data.audit.id);
    window.history.replaceState(window.history.state,"",url);
    if(resumeScope)try {
      const key=`physical-audit-active:${resumeScope}`;
      if(data.canEdit)localStorage.setItem(key,data.audit.id);
      else if(localStorage.getItem(key)===data.audit.id)localStorage.removeItem(key);
    }catch{}
  };
  const loadHistory = async () => {
    const r = await fetch(endpoint, { cache: "no-store" });
    const d = await r.json();
    if (!r.ok) throw Error(d.error);
    setHistory(
      (d.audits || []).filter((a: any) =>
        stations.some((s) => s.code === a.station_code),
      ),
    );
  };
  const reload = async (id: string) => {
    const r = await fetch(`${endpoint}?id=${id}`, { cache: "no-store" }),
      d = await r.json();
    if (!r.ok) throw Error(d.error);
    d.canEdit = d.canEdit && !readOnly;
    rememberAudit(d);
    setView(d);
    return d;
  };
  function persistQueue() {
    setQueueCount(queue.current.length);
    try {
      const id = live.current?.audit.id;
      if (id)
        localStorage.setItem(
          `physical-audit-queue:${id}`,
          JSON.stringify(queue.current),
        );
    } catch {
      setError(
        "Device storage is unavailable. Keep this screen open until all scans are saved.",
      );
    }
  }
  async function pump() {
    if (pumping.current) return;
    pumping.current = true;
    try {
      while (queue.current.length) {
        const batch = queue.current.slice(0,20), id=batch[0].id;
        const d = await api({ id, scans:batch, action: "scan-batch" });
        const results = Array.isArray(d.results) ? d.results : [];
        const saved = batch.flatMap(task => {
          const result=results.find((r:any)=>r.eventId===task.eventId && r.event?.id===task.eventId);
          if(!result)return [];
          const feedback=auditScanFeedback(result.event,live.current?.items || [],live.current?.custody || [],task.tid);
          return [{...feedback,tid:task.tid,savedAt:result.event.created_at,auditId:id,eventId:task.eventId,pending:false,event:result.event}];
        });
        const acknowledged=new Set(saved.map(s=>s.eventId));
        queue.current=queue.current.filter(task=>!acknowledged.has(task.eventId));
        persistQueue();
        setView((v: AuditView | null) =>
          v?.audit.id === id
            ? {
                ...v,
                events: [...v.events,...saved.filter(s=>!v.events.some(e=>e.id===s.eventId)).map(s=>s.event)],
              }
            : v,
        );
        setRecentScans(rows => rows.some(r=>r.pending) || rows.some(r=>acknowledged.has(r.eventId)) ? rows.map(r=>saved.find(s=>s.eventId===r.eventId)||r) : saved.length ? saved.slice(-3).reverse() : rows);
        const last=saved.at(-1);
        if(last){ sound.play(saved.some(s=>s.tone==='error')?'error':last.tone); setNotice(queue.current.length ? `${queue.current.length} scan(s) saving · continue scanning` : `${last.tid} · ${last.message}`); }
        if(saved.length!==batch.length)throw Error(results.find((r:any)=>r.error)?.error || "Some scans were not acknowledged. Retry safely.");
      }
    } catch (e) {
      sound.play("error");
      setError(
        `${e instanceof Error ? e.message : "Connection interrupted"}. ${queue.current.length} scan(s) waiting on this device. Retry before closing.`,
      );
    } finally {
      pumping.current = false;
    }
  }
  async function openAudit(id: string) {
    if (queue.current.length) {
      setError("Save the queued scans before switching audits.");
      return;
    }
    setBusy("Opening audit");
    setError("");
    try {
      const d = await reload(id);
      live.current = d;
      setStation(d.audit.station_code);
      setExpanded("");
      setPage(1);
      setStatuses([]);
      setQuery("");
      try {
        const saved = JSON.parse(
          localStorage.getItem(`physical-audit-queue:${id}`) || "[]",
        );
        queue.current = Array.isArray(saved) ? saved : [];
      } catch {
        queue.current = [];
      }
      setQueueCount(queue.current.length);
      if (d.canEdit) void pump();
    } catch (e) {
      setError(String((e as Error).message));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    device.current = crypto.randomUUID();
    try {
      device.current =
        localStorage.getItem("physical-audit-device") || device.current;
      localStorage.setItem("physical-audit-device", device.current);
    } catch {
      setError(
        "Device storage is unavailable. Keep this screen open until all scans are saved.",
      );
    }
    void loadHistory().catch((e) => setError(e.message));
    let lastAudit: string|null=null;
    if(resumeScope)try{lastAudit=localStorage.getItem(`physical-audit-active:${resumeScope}`);}catch{}
    const requested = initialAuditId ?? new URLSearchParams(window.location.search).get("audit") ?? lastAudit;
    if (requested) void openAudit(requested);
    return () => exportAbort.current?.abort();
  }, []);
  useEffect(() => {
    onQueueChange?.(queueCount);
  }, [queueCount, onQueueChange]);
  useEffect(() => {
    setFacts({});
    setAges([]);
    setAcknowledgeCustody(false);
    setNotify(false);
    setRemarks("");
    setShowClose(false);
    setShowPhoto(false);
    setPhoto(null);
    setPhotoNote("");
    setShowImport(false);
    setImportPreview([]);
    setImportFile(null);
    setImportResult("");
    setNotice("");
    setRecentScans(rows => rows.filter(r => r.auditId === view?.audit.id));
    setScanDetail(null);
    setScanFocus(Boolean(view?.canEdit));
    if (!view) return;
    const controller = new AbortController();
    fetch(`${endpoint}/evidence?id=${view.audit.id}`, {
      signal: controller.signal,
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.facts) setFacts(d.facts);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [view?.audit.id, view?.canExport]);
  useEffect(() => {
    const online = () => void pump();
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (queue.current.length) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  useEffect(() => {
    if (!view?.canEdit || !scanReady || busy) return;
    let buffer = "",
      times: number[] = [];
    const reset = () => {
      buffer = "";
      times = [];
    };
    const key = (e: KeyboardEvent) => {
      if (
        !e.isTrusted ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        document.activeElement !== scanZone.current ||
        (e.target instanceof Element &&
          e.target.closest("input,textarea,select,[contenteditable=true]"))
      ) {
        reset();
        return;
      }
      if (e.key === "Enter") {
        if (!buffer) return;
        e.preventDefault();
        const tid = buffer.toUpperCase(),
          gaps = times.slice(1).map((t, i) => t - times[i]),
          validEnd = validScannerTerminator(times.at(-1), performance.now());
        buffer = "";
        times = [];
        if (!validEnd || !validScannerBurst(tid, gaps)) {
          sound.play("error");
          setError(
            "Scan the barcode continuously with Enter suffix. Manual entry is disabled.",
          );
          return;
        }
        const eventId=crypto.randomUUID();
        queue.current.push({
          id: view.audit.id,
          eventId,
          tid,
          gaps,
          device: device.current,
          scannedAt: new Date().toISOString(),
        });
        persistQueue();
        const source=live.current?.items.find(r=>r.tid===tid) || live.current?.custody.find(r=>r.tid===tid);
        setRecentScans(rows=>[{tid,eventId,auditId:view.audit.id,savedAt:"",pending:true,tone:"queued" as const,message:"Captured · saving · scan next",sourceStatus:source?.state,updatedAt:source?.updatedAt,value:source?.value,paymentMethod:source?.paymentMethod,handling:source?.handling},...rows].slice(0,3));
        setNotice(`${tid} · captured · scan next`);
        setError("");
        if (!navigator.onLine) {
          sound.play("queued");
          setNotice(`${tid} · offline, queued on this device · not saved yet`);
        } else void pump();
        return;
      }
      if (e.key.length !== 1) return;
      sound.arm();
      const now = performance.now();
      if (times.length && now - times[times.length - 1] > 150) {
        buffer = "";
        times = [];
      }
      if (buffer.length >= 80) {
        buffer = "";
        times = [];
        return;
      }
      e.preventDefault();
      buffer += e.key;
      times.push(now);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("focusin", reset);
    document.addEventListener("paste", reset);
    window.addEventListener("blur", reset);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("focusin", reset);
      document.removeEventListener("paste", reset);
      window.removeEventListener("blur", reset);
    };
  }, [view?.audit.id, view?.canEdit, scanReady, busy]);
  const scans = useMemo(
    () => view?.events.filter((e) => e.kind === "scan") || [],
    [view],
  ),
    summary = useMemo(() => stockSummary(view?.items || [], scans), [view, scans]);
  const currentFact = recentScans[0] ? scanFacts[`${view?.audit.id}:${recentScans[0].tid}`] : undefined;
  const currentScan = recentScans[0] ? auditFeedbackWithLookup(recentScans[0], currentFact?.data, view?.audit.station_code || station) : undefined;
  const scanned = useMemo(() => new Map(scans.map((e) => [e.tracking_id, e])), [scans]);
  const rows = useMemo(() => {
    if (!view) return [];
    const known=new Map<string,StockItem>([...(view.audit.baseline?.rows || []),...view.custody].map((r:StockItem)=>[r.tid,r]));
    return [
      ...view.items.map((i) => ({
        ...i,
        status: scanned.has(i.tid) ? "Matched" : "Pending",
      })),
      ...summary.extra.map((tid) => ({
        tid,
        displayTid: scanned.get(tid)?.displayTid,
        state: "Outside starting shipment list",
        kind: "review" as const,
        value: null,
        updatedAt: null,
        driverId: null,
        ...known.get(tid),
        status: "Extra",
      })),
    ];
  }, [view, scanned, summary]);
  const searched = rows.filter((r) =>
    `${r.displayTid || r.tid} ${r.state}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const ageOf = (r: StockItem) => facts[r.tid]?.ageBucket || "Unverified";
  const choices = [
    ...new Set(
      searched
        .filter((r) => !ages.length || ages.includes(ageOf(r)))
        .map((r) => r.status)
        .concat(statuses),
    ),
  ];
  const ageChoices = [
    ...new Set(
      searched
        .filter((r) => !statuses.length || statuses.includes(r.status))
        .map(ageOf)
        .concat(ages),
    ),
  ];
  const filtered = searched.filter(
    (r) =>
      (!statuses.length || statuses.includes(r.status)) &&
      (!ages.length || ages.includes(ageOf(r))),
  );
  useEffect(() => {
    setPage((previous) =>
      Math.min(previous, Math.max(1, Math.ceil(filtered.length / 50))),
    );
  }, [filtered.length]);
  const visible = filtered.slice((page - 1) * 50, page * 50),
    labels = view?.events.filter((e) => e.kind === "label") || [],
    lastCheck = view?.events.filter((e) => e.kind === "check").at(-1);
  async function start(inspect = false) {
    setBusy("Checking expected shipments");
    setError("");
    setPreflight(null);
    try {
      const d = await api({
        action: inspect ? "inspect" : "start",
        station,
        id: crypto.randomUUID(),
        preflightTicket: inspect ? undefined : preflightTicket.current,
      });
      if (inspect) {
        preflightTicket.current = d.preflightTicket || null;
        setPreflightFull(d.blind === false);
        setPreflight(d.preflight);
        return;
      }
      rememberAudit(d);
      setView(d);
      live.current = d;
      try {
        const saved = JSON.parse(
          localStorage.getItem(`physical-audit-queue:${d.audit.id}`) || "[]",
        );
        queue.current = Array.isArray(saved) ? saved : [];
      } catch {
        queue.current = [];
      }
      setQueueCount(queue.current.length);
      if (d.canEdit) void pump();
      await loadHistory();
    } catch (e) {
      setPreflightFull(false);
      setError((e as Error).message);
      setPreflight(
        (e as Error & { preflight?: StockCapture }).preflight || null,
      );
    } finally {
      setBusy("");
    }
  }
  async function action(name: string) {
    if (!view || queue.current.length) return;
    setBusy(
      name === "check" ? "Rechecking shipments and movements" : "Saving audit",
    );
    setError("");
    try {
      const result = await api({
        action: name,
        id: view.audit.id,
        remarks,
        notify,
        acknowledgeCustody,
      });
      rememberAudit(result);
      setView(result);
      setShowClose(false);
      await loadHistory();
      if (name === "complete") onCompleted?.(view.audit.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function savePhoto() {
    if (!view || !photo) return;
    setBusy("Saving label photo");
    setError("");
    try {
      const f = new FormData();
      f.set("id", view.audit.id);
      f.set("photo", photo);
      f.set("note", photoNote);
      const r = await fetch(`${endpoint}/photo`, { method: "POST", body: f }),
        d = await r.json();
      if (!r.ok) throw Error(d.error);
      await reload(view.audit.id);
      setPhoto(null);
      setPhotoNote("");
      setShowPhoto(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function parseExcelTids(file: File): Promise<string[]> {
    const { read, utils } = await import("xlsx");
    const buf = await file.arrayBuffer();
    const wb = read(buf, { type: "array" });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows: any[][] = utils.sheet_to_json(sheet, { header: 1, defval: "" });
    const tids: string[] = [];
    for (const row of rows) {
      for (const cell of row) {
        const val = String(cell ?? "").trim().toUpperCase();
        if (/^[A-Z0-9][A-Z0-9_-]{3,79}$/.test(val)) tids.push(val);
      }
    }
    return [...new Set(tids)];
  }
  async function handleImportFile(file: File) {
    setImportFile(file);
    setImportResult("");
    try {
      const tids = await parseExcelTids(file);
      setImportPreview(tids);
    } catch {
      setImportPreview([]);
      setImportResult("Could not read the file. Upload an .xlsx or .xls file.");
    }
  }
  async function submitImport() {
    if (!view || !importPreview.length) return;
    setImporting(true);
    setImportResult("");
    try {
      // Send all TIDs in one API call (server parallelises internally).
      // The 2000-TID server limit matches what parseExcelTids deduplicates to.
      const CHUNK = 500;
      let lastView: AuditView | null = null;
      for (let i = 0; i < importPreview.length; i += CHUNK) {
        const chunk = importPreview.slice(i, i + CHUNK);
        setImportResult(`Saving ${i + chunk.length} of ${importPreview.length}…`);
        lastView = await api({ action: "import-batch", id: view.audit.id, tids: chunk });
      }
      if (lastView) { setView(lastView); live.current = lastView; }
      setImportResult(`Done. ${importPreview.length} tracking IDs imported.`);
      setImportPreview([]);
      setImportFile(null);
      setShowImport(false);
    } catch (e) {
      setImportResult((e as Error).message);
    } finally {
      setImporting(false);
    }
  }
  async function download(format: "xlsx" | "pdf" | "age") {
    if (!view || (!view.canExport && format !== "age") || exporting) return;
    const controller = new AbortController();
    exportAbort.current = controller;
    setExporting("Preparing report");
    setError("");
    try {
      if (detailed || format === "age") {
        let offset = 0,
          done = false;
        while (!done) {
          const r = await fetch(`${endpoint}/evidence`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ id: view.audit.id, offset }),
            signal: controller.signal,
          });
          const d = await r.json();
          if (!r.ok) throw Error(d.error);
          offset = d.next;
          done = d.done;
          setExporting(`Checking shipment details ${offset}/${d.total}`);
        }
        if (format === "age") return;
        const r = await fetch(`${endpoint}/evidence?id=${view.audit.id}`, {
          signal: controller.signal,
        });
        const d = await r.json();
        if (d.facts) setFacts(d.facts);
      }
      const r = await fetch(
        `${endpoint}/export?id=${view.audit.id}&format=${format}&detailed=${detailed}`,
        { signal: controller.signal },
      );
      if (!r.ok) {
        const d = await r.json();
        throw Error(d.error);
      }
      const url = URL.createObjectURL(await r.blob()),
        a = document.createElement("a");
      a.href = url;
      a.download = `shipment-audit-${view.audit.station_code}-${view.audit.id.slice(0, 8)}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setExporting("");
      exportAbort.current = null;
    }
  }
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>OPERATIONS · STATION CONTROL</span>
          <h1>Physical Shipment Audit</h1>
          <p>
            Capture expected shipments. Scan every parcel. Reconcile the
            difference.
          </p>
        </div>
        <div className={styles.segmented} aria-label="Shipment audit sections">
          <button
            aria-pressed={!showHistory}
            onClick={() => setShowHistory(false)}
          >
            <Barcode size={16} />
            Scan audit
          </button>
          <button
            aria-pressed={showHistory}
            onClick={() => setShowHistory(true)}
          >
            <History size={16} />
            Audit reports
          </button>
        </div>
      </header>
      {error && (
        <div className={styles.error} role="alert">
          {error}
        </div>
      )}
      <div hidden={!showHistory}>
        <PhysicalAuditReports
          active={showHistory}
          stationCodes={stations.map((s) => s.code)}
          disabled={Boolean(busy) || queueCount > 0}
          onOpen={(id) => {
            setShowHistory(false);
            void openAudit(id);
          }}
        />
      </div>
      {!showHistory &&
        (!view ? (
          <section className={styles.start}>
            <div className={styles.startHeading}>
              <h2><Barcode size={18} /> Station readiness</h2>
              <small>Check → Scan → Reconcile</small>
            </div>
            <div className={styles.toolbar}>
              <label>
                Station
                <select
                  value={station}
                  disabled={Boolean(busy)}
                  onChange={(e) => {
                    setStation(e.target.value);
                    setPreflight(null);
                  }}
                >
                  {stations.map((s) => (
                    <option value={s.code} key={s.code}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className={styles.primary}
                onClick={() => void start(true)}
                disabled={readOnly || Boolean(busy) || !station}
              >
                {busy || (preflight ? "Recheck station" : "Check station readiness")}
              </button>
            </div>
            <small>
              Includes today's receipts and returns. Pause shipment movement while scanning.
            </small>
            {history
              .filter(
                (a) => a.station_code === station && a.status === "scanning",
              )
              .map((a) => (
                <div className={styles.resume} key={a.id}>
                  <div>
                    <strong>Audit already in progress</strong>
                    <small>
                      {a.created_by_name} · {when(a.created_at)} IST
                    </small>
                  </div>
                  <button
                    disabled={Boolean(busy)}
                    onClick={() => void openAudit(a.id)}
                  >
                    Resume / view audit
                  </button>
                </div>
              ))}
            {preflight && (
              <div className={styles.preflight}>
                <div className={styles.readinessBar}>
                  <div><strong>{preflight.rows.filter((r) => r.kind === "expected").length}</strong><span>Expected at station</span></div>
                  {preflight.rows.some((r) => r.kind === "review") && (
                    <span className={styles.conflictBadge}>{preflight.rows.filter((r) => r.kind === "review").length} source conflicts</span>
                  )}
                <button
                  className={styles.primary}
                  disabled={readOnly || Boolean(busy)}
                  onClick={() => void start()}
                >
                  <Barcode size={18} /> Start scanning
                </button>
                </div>
                <CustodyList
                  rows={preflight.rows.filter((r) => r.kind !== "expected")}
                  capturedAt={preflight.capturedAt}
                  station={station}
                  fullDetails={preflightFull}
                />
                <small>Parcels with associates are excluded from the station count. New returns are checked at closure.</small>
              </div>
            )}
          </section>
        ) : (
          <>
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>
                    {view.audit.station_code}{" "}
                    <span className={styles.chip}>{view.audit.status}</span>
                  </h2>
                  <small>
                    Captured {when(view.audit.source_at)} IST ·{" "}
                    {view.audit.created_by_name}
                  </small>
                </div>
                <div className={styles.toolbar}>
                  {view.canExport ? (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={detailed}
                          onChange={(e) => setDetailed(e.target.checked)}
                        />{" "}
                        Include shipment history & details
                      </label>
                      <button
                        disabled={Boolean(exporting)}
                        onClick={() => void download("xlsx")}
                      >
                        <Download size={15} /> Excel
                      </button>
                      <button
                        disabled={Boolean(exporting)}
                        onClick={() => void download("pdf")}
                      >
                        <Download size={15} /> PDF
                      </button>
                    </>
                  ) : (
                    <span className={styles.chip}>
                      Blind audit · downloads unlock after completion
                    </span>
                  )}
                  {view.audit.status !== "scanning" && (
                    <button
                      onClick={() => {
                        const url=new URL(window.location.href);url.searchParams.delete("audit");window.history.replaceState(window.history.state,"",url);
                        setView(null);
                        setPreflight(null);
                      }}
                    >
                      New audit
                    </button>
                  )}
                </div>
              </div>
              {exporting && (
                <div className={styles.warning}>
                  {exporting}{" "}
                  <button onClick={() => exportAbort.current?.abort()}>
                    Stop
                  </button>
                </div>
              )}
              <div className={styles.stats}>
                {[
                  ["Expected", summary.expected],
                  ["Available · scanned", summary.scanned],
                  ["Matched", summary.matched],
                  [
                    view.audit.status === "scanning"
                      ? "Still to scan"
                      : "Missing",
                    summary.missing.length,
                  ],
                  ["Extra", summary.extra.length],
                  ["Label issues", labels.length],
                ].map(([label, value]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong>{value}</strong>
                  </div>
                ))}
                <div>
                  <span>Unscanned value</span>
                  <strong>{money(summary.missingValue)}</strong>
                  {summary.unknownValues > 0 && (
                    <small>+ {summary.unknownValues} values unavailable</small>
                  )}
                </div>
              </div>
              <div className={styles.progressRow}>
                <progress
                  max={Math.max(1, summary.expected)}
                  value={summary.matched}
                  aria-label="Expected shipments scanned"
                />
                <small>
                  {summary.matched} / {summary.expected} expected parcels
                  scanned · {scans.filter((e) => e.duplicate).length} duplicate
                  scans ignored
                </small>
              </div>
              {!view.canEdit && view.audit.status === "scanning" && (
                <p className={styles.warning}>
                  Viewing {view.audit.created_by_name}’s audit. Only the
                  assigned auditor can scan.
                </p>
              )}
              <div className={view.canEdit && scanFocus ? styles.scanFocus : undefined} role={view.canEdit && scanFocus ? "dialog" : undefined} aria-modal={view.canEdit && scanFocus ? true : undefined} aria-label={view.canEdit && scanFocus ? "Focused shipment scanning" : undefined} data-colour={currentScan?.tone === "error" ? "red" : currentScan?.handling?.colour || "slate"}>
              {view.canEdit && <div className={styles.focusHeader}>
                <strong>{view.audit.station_code} · Shipment scan</strong>
                <span>{summary.matched}/{summary.expected} matched · {summary.missing.length} left · {summary.extra.length} extra</span>
                <button type="button" onClick={() => { setScanFocus(!scanFocus); scanZone.current?.focus(); }}>{scanFocus ? "Back to audit" : "Focus view"}</button>
              </div>}
              {scanFocus && error && <p className={styles.warning} role="alert">{error}</p>}
              {view.canEdit && (
                <div
                  ref={scanZone}
                  tabIndex={0}
                  onClick={(e) => {
                    sound.arm();
                    if (!(e.target as Element).closest("button"))
                      scanZone.current?.focus();
                  }}
                  onFocus={(e) =>
                    setScannerFocused(e.target === scanZone.current)
                  }
                  onBlur={() => setScannerFocused(false)}
                  className={styles.scanner}
                  onPaste={(e) => { e.preventDefault(); sound.play("error"); setError("Paste is not accepted. Use the barcode scanner."); }}
                >
                  <Barcode size={26} />
                  <div>
                    <strong>
                      {!scanReady
                        ? "Scanner paused"
                        : scannerFocused
                          ? "Scanner ready · scan now"
                          : "Click here to activate scanner"}
                    </strong>
                    <small>
                      USB / Bluetooth · Enter suffix · no typing or paste
                    </small>
                    <span>
                      {notice || (recentScans.length ? "Last scan saved · continue scanning" : "Scan the first parcel")}
                    </span>
                  </div>
                  <div className={styles.toolbar}>
                    <button type="button" aria-pressed={sound.enabled} onClick={() => { sound.toggle(); scanZone.current?.focus(); }}>
                      {sound.enabled ? <Volume2 size={16} /> : <VolumeX size={16} />}{sound.enabled ? "Sound on" : "Sound off"}
                    </button>
                    {sound.enabled && <button type="button" onClick={() => { void sound.test(); scanZone.current?.focus(); }}>Test sound</button>}
                    <button onClick={() => setScanReady(!scanReady)}>
                      {scanReady ? "Pause" : "Resume"}
                    </button>
                    <button onClick={() => setShowPhoto(!showPhoto)}>
                      <Camera size={16} /> Label issue
                    </button>
                    <button onClick={() => { setShowImport(!showImport); setImportResult(""); }}>
                      <FileSpreadsheet size={16} /> Import Excel
                    </button>
                  </div>
                  {sound.unavailable && sound.enabled && <small>Click Test sound to enable audio. Check device volume if silent.</small>}
                </div>
              )}
              {view.canEdit && recentScans.length > 0 && (
                <div className={styles.scanResult} data-colour={currentScan!.pending ? "slate" : currentScan!.tone === "error" ? "red" : currentScan!.handling?.colour || "green"} role="status" aria-live="polite" aria-atomic="true">
                  <small>AMAZON SOURCE STATUS {currentScan!.shipmentType ? `· ${currentScan!.shipmentType}` : ""}</small>
                  <div className={styles.scanResultTop}><strong>{currentScan!.sourceStatus?.replaceAll("_", " ") || "Status needs checking"}</strong><b>{currentScan!.tid}</b></div>
                  <h3>{currentScan!.handling?.label || currentScan!.message}</h3>
                  <div>{currentScan!.handling?.detail || ""} <span>· {currentScan!.message}</span></div>
                  <div className={styles.scanMeta}><b>{auditPaymentLabel(currentScan!.paymentMethod)}</b><b>Value {money(currentScan!.value ?? null)}</b><span>Updated {when(currentScan!.updatedAt || "")} IST</span></div>
                  <small>{currentFact?.state === "loading" ? "Checking SCC details in background · continue scanning" : currentFact?.state === "unavailable" ? "SCC details unavailable · scan remains saved; use Details to retry" : `Source checked ${when(currentFact?.data?.observedAt || currentScan!.handling?.checkedAt || view.audit.source_at)} IST`}</small>
                  <button type="button" disabled={currentScan!.pending} onClick={() => { setScanReady(false); setScanDetail(currentScan!.tid); }}>Shipment details · SCC</button>
                  {recentScans.length > 1 && <div className={styles.recentScans}>{recentScans.slice(1).map((s, i) => <button type="button" key={s.eventId} disabled={s.pending} onClick={() => { setScanReady(false); setScanDetail(s.tid); }}><b>{s.tid}</b> · {s.handling?.label || s.message}</button>)}</div>}
                </div>
              )}
              {view.canEdit && scanFocus && recentScans.length === 0 && <div className={styles.scanWelcome}><Barcode size={64} /><h2>Ready for the first parcel</h2><p>Scan continuously. Captures save in the background.</p></div>}
              {scanDetail && <div className={styles.scanDetails}>
                <div className={styles.focusHeader}><strong>Shipment details</strong><button type="button" onClick={() => { setScanDetail(null); setScanReady(true); scanZone.current?.focus(); }}>Close & resume scanning</button></div>
                <TrackingDetailModal inline trackingId={scanDetail} stationHint={view.audit.station_code} onLookupComplete={(data) => setScanFacts(rows => ({ ...rows, [`${view.audit.id}:${data.trackingId}`]: { state: "ready", data: mergeAuditLookup(rows[`${view.audit.id}:${data.trackingId}`]?.data, { ...data, observedAt: new Date().toISOString() }) } }))} onClose={() => { setScanDetail(null); setScanReady(true); scanZone.current?.focus(); }} />
              </div>}
              {view.canEdit && <details className={styles.soundGuide}><summary>Handling colours & sounds</summary><div className={styles.toolbar}>
                {([['dispatch', 'Blue · delivery'], ['hold', 'Amber · HCR aside'], ['return', 'Red · return / route check'], ['review', 'Grey · check history'], ['error', 'Duplicate / extra'], ['queued', 'Not saved yet']] as [AuditScanTone, string][]).map(([tone, label]) => <button key={tone} type="button" disabled={!sound.enabled} onClick={() => { void sound.test(tone); scanZone.current?.focus(); }}>{label} ♪</button>)}
              </div></details>}
              {queueCount > 0 && (
                <div className={styles.warning}>
                  <WifiOff size={16} /> {queueCount} scan(s) waiting to save{" "}
                  <button
                    onClick={() => {
                      setError("");
                      void pump();
                    }}
                  >
                    Retry saving
                  </button>
                </div>
              )}
              {showImport && (
                <div className={styles.inline}>
                  <h3><FileSpreadsheet size={16} /> Import from Excel</h3>
                  <p>
                    Upload an .xlsx or .xls file. All cells that look like tracking IDs are extracted automatically — no need to pick a column.
                    Each unique ID is submitted as a scan on your behalf.
                  </p>
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImportFile(f); }}
                  />
                  {importPreview.length > 0 && (
                    <>
                      <p><strong>{importPreview.length} tracking IDs found.</strong> First few: {importPreview.slice(0, 5).join(", ")}{importPreview.length > 5 ? ` and ${importPreview.length - 5} more.` : "."}</p>
                      <button
                        className={styles.primary}
                        disabled={importing || !importPreview.length}
                        onClick={() => void submitImport()}
                      >
                        {importing ? importResult || "Importing…" : `Import ${importPreview.length} tracking IDs`}
                      </button>
                    </>
                  )}
                  {importResult && <p>{importResult}</p>}
                </div>
              )}
              {showPhoto && (
                <div className={styles.inline}>
                  <h3>Unreadable or missing label</h3>
                  <p>
                    A photo records the parcel; it does not clear an
                    unidentified missing shipment.
                  </p>
                  <input
                    type="file"
                    accept="image/jpeg,image/png"
                    capture="environment"
                    onChange={(e) => setPhoto(e.target.files?.[0] || null)}
                  />
                  <textarea
                    placeholder="What is visible on the parcel? Shelf / bag / location"
                    value={photoNote}
                    onChange={(e) => setPhotoNote(e.target.value)}
                  />
                  <button
                    className={styles.primary}
                    disabled={!photo || !photoNote.trim() || Boolean(busy)}
                    onClick={() => void savePhoto()}
                  >
                    Save photo exception
                  </button>
                </div>
              )}
              </div>
            </section>
            <section className={styles.panel}>
              {view.audit.status === "completed" ? <CompletedCustody view={view}/> : <details open={view.custody.length > 0}>
                <summary>
                  <strong>Out on road / RTS pending</strong> ·{" "}
                  {view.custody.length}
                </summary>
                <CustodyList
                  rows={view.custody}
                  station={view.audit.station_code}
                  fullDetails={view.canExport && !view.blind}
                  capturedAt={
                    view.custodyCapturedAt || view.audit.source_at
                  }
                />
              </details>}
            </section>
            <section className={styles.panel}>
              <div className={styles.toolbar}>
                <input
                  aria-label="Search shipments"
                  placeholder="Search list only · does not scan"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(1);
                  }}
                />
                <div className={styles.filters}>
                  {choices.map((s) => (
                    <label key={s}>
                      <input
                        type="checkbox"
                        checked={statuses.includes(s)}
                        onChange={() => {
                          setStatuses(
                            statuses.includes(s)
                              ? statuses.filter((v) => v !== s)
                              : [...statuses, s],
                          );
                          setPage(1);
                        }}
                      />
                      {s}
                    </label>
                  ))}
                </div>
                <span>{filtered.length} shipments</span>
                <details>
                  <summary>Station ageing</summary>
                  <div className={styles.filters}>
                    {ageChoices.map((age) => (
                      <label key={age}>
                        <input
                          type="checkbox"
                          checked={ages.includes(age)}
                          onChange={() => {
                            setAges(
                              ages.includes(age)
                                ? ages.filter((a) => a !== age)
                                : [...ages, age],
                            );
                            setPage(1);
                          }}
                        />
                        {age}
                      </label>
                    ))}
                  </div>
                  <small>
                    Based on verified receipt history. Unloaded history stays
                    unverified.
                  </small>
                  <button
                    disabled={Boolean(exporting)}
                    onClick={() => void download("age")}
                  >
                    Verify ageing
                  </button>
                </details>
              </div>
              <div className={styles.parcels}>
                {visible.map((row) => (
                  <article key={row.tid}>
                    <button
                      className={styles.parcel}
                      onClick={() =>
                        setExpanded(expanded === row.tid ? "" : row.tid)
                      }
                    >
                      <span
                        className={`${styles.dot} ${row.status === "Matched" ? styles.green : row.status === "Extra" ? styles.red : styles.amber}`}
                      />
                      <strong>{row.displayTid || row.tid}</strong>
                      <span className={styles.state}>{row.state}</span>
                      <span>{money(row.value)}</span>
                      <span className={styles.chip}>{row.status}</span>
                      <span className={styles.chip}>{ageOf(row)}</span>
                      <ChevronDown size={16} />
                    </button>
                    {expanded === row.tid && (
                      <div className={styles.inline}>
                        <small>
                          Source update: {when(row.updatedAt || "")} ·{" "}
                          {scanned.get(row.tid)
                            ? `Scanned by ${scanned.get(row.tid).actor_name} at ${when(scanned.get(row.tid).created_at)} IST`
                            : "Not scanned"}
                        </small>
                        {!view.blind ? (
                          <PackageDetail
                            tid={row.tid}
                            station={view.audit.station_code}
                            auditId={view.audit.id}
                          />
                        ) : (
                          <p>
                            Expected shipment identity and details unlock after
                            completion.
                          </p>
                        )}
                      </div>
                    )}
                  </article>
                ))}
              </div>
              <div className={styles.pagination}>
                <button disabled={page <= 1} onClick={() => setPage(page - 1)}>
                  Previous
                </button>
                <span>
                  Page {page} of {Math.max(1, Math.ceil(filtered.length / 50))}
                </span>
                <button
                  disabled={page * 50 >= filtered.length}
                  onClick={() => setPage(page + 1)}
                >
                  Next
                </button>
              </div>
            </section>
            {labels.length > 0 && (
              <section className={styles.panel}>
                <h2>Label exceptions</h2>
                <div className={styles.photos}>
                  {labels.map((e) => (
                    <details key={e.id}>
                      <summary>
                        <Camera size={15} />
                        {e.data.note}
                        <small>
                          {e.actor_name} · {when(e.created_at)} IST
                        </small>
                      </summary>
                      <img
                        alt="Parcel label exception"
                        loading="lazy"
                        src={`${endpoint}/photo?id=${view.audit.id}&event=${e.id}`}
                      />
                    </details>
                  ))}
                </div>
              </section>
            )}
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <h2>Closing check</h2>
                {view.canEdit && (
                  <button
                    disabled={Boolean(busy) || queueCount > 0}
                    onClick={() => void action("check")}
                  >
                    <RefreshCw size={16} />{" "}
                    {busy === "Rechecking shipments and movements"
                      ? busy
                      : "Recheck shipments"}
                  </button>
                )}
              </div>
              {lastCheck ? (
                <p>
                  Checked {when(lastCheck.created_at)} IST ·{" "}
                  {lastCheck.data.changes.arrived.length} new arrivals ·{" "}
                  {lastCheck.data.changes.moved.length} movements ·{" "}
                  {lastCheck.data.changes.openRoutes.length} open route records
                </p>
              ) : (
                <p>
                  Recheck before completion. Movements never remove parcels from
                  the original list.
                </p>
              )}
              <div className={styles.reconciliation}>
                <strong>
                  Expected {summary.expected} = matched {summary.matched} +
                  missing {summary.missing.length}
                </strong>
                <span>
                  Available {summary.scanned} = matched {summary.matched} +
                  extra {summary.extra.length}
                </span>
                <small>
                  {view.custody.length} custody / source records tracked
                  separately ·{" "}
                  {queueCount
                    ? `${queueCount} scans not yet saved`
                    : view.audit.status === "scanning" ? "Saved automatically · leave and resume anytime before completion" : "Final submission locked · saved scan history retained"}
                </small>
              </div>
              {lastCheck?.data.changes.moved.length > 0 && (
                <details>
                  <summary>View movement exceptions</summary>
                  {lastCheck.data.changes.moved.map((r: StockItem) => (
                    <p key={r.tid}>
                      {r.displayTid || r.tid} ·{" "}
                      {scanned.has(r.tid)
                        ? "Physically scanned"
                        : "Still unscanned — retained in discrepancy list"}
                    </p>
                  ))}
                </details>
              )}
              {view.canEdit && (
                <>
                  <div className={styles.toolbar}>
                    <button
                      className={styles.primary}
                      disabled={Boolean(busy) || queueCount > 0 || !lastCheck}
                      onClick={() => setShowClose(!showClose)}
                    >
                      <CheckCircle2 size={16} /> Finish audit
                    </button>
                    <button
                      disabled={Boolean(busy) || queueCount > 0}
                      onClick={() => {
                        setShowClose(true);
                        setRemarks("");
                      }}
                    >
                      Cancel audit
                    </button>
                  </div>
                  {showClose && (
                    <div className={styles.inline}>
                      <strong>
                        {summary.missing.length} unscanned ·{" "}
                        {summary.extra.length} extra · {labels.length} label
                        exceptions
                      </strong>
                      <small>Completing locks this audit. Unscanned expected shipments become missing. To continue later, leave this draft open.</small>
                      <textarea
                        placeholder="Closing findings / reason for cancellation"
                        value={remarks}
                        onChange={(e) => setRemarks(e.target.value)}
                      />
                      <label className={styles.preference}>
                        <input
                          type="checkbox"
                          role="switch"
                          checked={notify}
                          onChange={(e) => setNotify(e.target.checked)}
                        />{" "}
                        Email discrepancies to station & cluster manager · same
                        station chain
                      </label>
                      {view.custody.some((r) => r.kind === "review") && (
                        <label className={styles.preference}>
                          <input
                            type="checkbox"
                            checked={acknowledgeCustody}
                            onChange={(e) =>
                              setAcknowledgeCustody(e.target.checked)
                            }
                          />{" "}
                          Record{" "}
                          {
                            view.custody.filter((r) => r.kind === "review")
                              .length
                          }{" "}
                          source conflicts as exceptions
                        </label>
                      )}
                      <div className={styles.toolbar}>
                        <button
                          className={styles.primary}
                          disabled={
                            !remarks.trim() ||
                            Boolean(busy) ||
                            !lastCheck ||
                            (view.custody.some((r) => r.kind === "review") &&
                              !acknowledgeCustody) ||
                            queueCount > 0
                          }
                          onClick={() => void action("complete")}
                        >
                          Complete with recorded findings
                        </button>
                        <button
                          disabled={
                            !remarks.trim() || Boolean(busy) || queueCount > 0
                          }
                          onClick={() => void action("cancel")}
                        >
                          Confirm cancellation
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
              {view.audit.completion && (
                <div className={styles.inline}>
                  <strong>
                    {view.audit.completion.result === "matched"
                      ? "All recorded shipments matched"
                      : "Discrepancies recorded"}
                  </strong>
                  <p>{view.audit.completion.remarks}</p>
                  <small>Closed {when(view.audit.completed_at)} IST</small>
                  <p>
                    {view.mail
                      ? `Email: ${view.mail.status}${view.mail.error ? " · " + view.mail.error : ""}`
                      : "No email sent — notifications off or no discrepancies."}
                  </p>
                  {view.mail &&
                    ["blocked", "pending"].includes(view.mail.status) &&
                    !readOnly && (
                      <button
                        disabled={Boolean(busy)}
                        onClick={() => void action("retry-mail")}
                      >
                        Retry notification
                      </button>
                    )}
                </div>
              )}
              <details className={styles.timeline}>
                <summary>
                  <History size={15} /> Activity log · {view.events.length}{" "}
                  events
                </summary>
                {[...view.events]
                  .reverse()
                  .slice(0, 100)
                  .map((e) => (
                    <div key={e.id}>
                      <strong>
                        {e.kind === "scan"
                          ? e.duplicate
                            ? "Repeat scan"
                            : "Scanned"
                          : e.kind}
                      </strong>{" "}
                      {e.displayTid || e.tracking_id || ""}
                      <span>
                        {e.actor_name} · {when(e.created_at)} IST
                      </span>
                    </div>
                  ))}
                {view.events.length > 100 && (
                  <small>
                    Latest 100 events shown. All scan records remain saved.
                  </small>
                )}
              </details>
            </section>
          </>
        ))}
      {busy && (
        <div className={styles.busy} role="status">
          <RefreshCw size={16} />
          {busy}…
        </div>
      )}
    </main>
  );
}
function CompletedCustody({view}:{view:AuditView}) {
  const result=useMemo(()=>auditCustodyReconciliation(view),[view]);
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState("all");
  const [page,setPage]=useState(1);
  const [tracking,setTracking]=useState<string|null>(null);
  const rows=result.rows.filter(r=>(filter!=="pending" || (r.sourceRts && !r.physicallyConfirmed)) &&
    (filter!=="scanned" || Boolean(r.scanAt)) && `${r.tid} ${r.item.driverName || ""} ${r.item.driverId || ""} ${r.outcome}`.toLowerCase().includes(query.toLowerCase()));
  return <><h2>Custody after physical count</h2>
    <div className={styles.stats}>{[["RTS in source",result.sourceRts],["RTS scanned here",result.scannedRts],["RTS still unconfirmed",result.remainingRts]].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
    <small>Scanned here confirms physical presence. Amazon RTS still needs completion. Later route movements remain unconfirmed.</small>
    <details><summary>View route / RTS reconciliation · {result.rows.length} shipments</summary>
      <div className={styles.toolbar}><input aria-label="Search custody reconciliation" placeholder="Tracking ID or associate" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}}/>
      <select aria-label="Custody reconciliation filter" value={filter} onChange={e=>{setFilter(e.target.value);setPage(1);}}><option value="all">All custody</option><option value="pending">RTS still unconfirmed</option><option value="scanned">Physically scanned</option></select></div>
      {rows.slice((page-1)*10,page*10).map(r=><div className={styles.detail} key={r.tid}>
        <div className={styles.toolbar}><strong>{r.tid}</strong><span className={styles.chip}>{r.outcome}</span><button type="button" onClick={()=>setTracking(tracking===r.tid ? null : r.tid)}>SCC tracking</button></div>
        <small>{r.item.driverName || r.item.driverId || "Associate not supplied"} · Source: {r.sourceStatus} · {r.scanAt ? `Scanned ${when(r.scanAt)} IST · ${r.scanBy}` : "Not physically scanned"}</small>
        {tracking===r.tid && <TrackingDetailModal inline trackingId={r.tid} stationHint={view.audit.station_code} onClose={()=>setTracking(null)}/>}
      </div>)}
      {!rows.length && <p>No shipments match.</p>}
      {rows.length>10 && <div className={styles.pagination}><button disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button><span>{page} / {Math.ceil(rows.length/10)}</span><button disabled={page*10>=rows.length} onClick={()=>setPage(page+1)}>Next</button></div>}
    </details></>;
}
function CustodyList({
  rows,
  capturedAt,
  station,
  fullDetails = false,
}: {
  rows: StockItem[];
  capturedAt: string;
  station: string;
  fullDetails?: boolean;
}) {
  const [lookups, setLookups] = useState<Record<string, any>>({});
  useEffect(() => setLookups({}), [rows, capturedAt]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const groups = useMemo(
    () => auditCustodyGroups(rows.map(row=>{
      const data=lookups[row.tid];
      if(!data || data.status!=="found" || data.trackingId!==row.tid)return row;
      const custody=auditCustodyEvidence(data);
      return auditEvidenceMatches(row,custody)?{...row,custody,driverName:data.driverId===row.driverId && data.driverName ? data.driverName : row.driverName}:row;
    }), capturedAt),
    [rows, capturedAt,lookups],
  );
  const [search, setSearch] = useState(""),
    [page, setPage] = useState(1),
    [category, setCategory] = useState<string>("all"),
    [periods, setPeriods] = useState<string[]>([]);
  const searched = groups
    .map((g) => ({
      ...g,
      rows: g.rows.filter((r) =>
        `${g.name} ${g.driverId || ""} ${r.displayTid || r.tid} ${r.state} ${r.shipmentType || ""} ${r.label}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    }))
    .filter((g) => g.rows.length);
  const choices = [
    ...new Set([
      ...searched
        .filter((g) => category === "all" || g.category === category)
        .flatMap((g) => g.rows.map((r) => r.period)),
      ...periods,
    ]),
  ];
  const byPeriod = searched
    .map((g) => ({
      ...g,
      rows: g.rows.filter((r) => !periods.length || periods.includes(r.period)),
    }))
    .filter((g) => g.rows.length);
  const filtered = byPeriod.filter(
    (g) => category === "all" || g.category === category,
  );
  useEffect(
    () =>
      setPage((p) => Math.min(p, Math.max(1, Math.ceil(filtered.length / 6)))),
    [filtered.length],
  );
  const choose = (value: string) => {
    setCategory(value);
    setPage(1);
  };
  async function exportCustody() {
    if (!fullDetails || exporting || !filtered.length) return;
    setExporting(true);
    setExportError("");
    try {
      const data = custodyExportRows(filtered.flatMap((g) => g.rows), station, capturedAt);
      const XLSX = await import("xlsx");
      const book = XLSX.utils.book_new();
      for (const [name, rows] of [["Associates", data.associates], ["Shipments", data.shipments]] as const) {
        const sheet = XLSX.utils.json_to_sheet(rows);
        sheet["!autofilter"] = { ref: sheet["!ref"] || "A1" };
        sheet["!cols"] = Object.keys(rows[0] || {}).map((key) => ({ wch: /date|scan|captured|Associate|Status/i.test(key) ? 27 : 20 }));
        XLSX.utils.book_append_sheet(book, sheet, name);
      }
      XLSX.writeFile(book, `associate-custody-${station}-${category}-${capturedAt.slice(0, 10)}.xlsx`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "Export failed. Please retry.");
    } finally {
      setExporting(false);
    }
  }
  if (!rows.length)
    return <p>No parcels pending with associates in this capture.</p>;
  return (
    <div className={styles.custody}>
      <div className={styles.custodyCards}>
        {(
          [
            ["road", "Out on road"],
            ["rts", "RTS pending"],
          ] as const
        ).map(([key, label]) => {
          const matching = byPeriod.filter((g) => g.category === key);
          const count = matching.reduce((n, g) => n + g.rows.length, 0);
          const old = matching
            .flatMap((g) => g.rows)
            .filter((r) => r.age !== null && r.age > 0).length;
          const associates = matching.filter(
            (g) => !g.key.endsWith(":unassigned"),
          ).length;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={category === key}
              className={key === "road" ? styles.roadCard : styles.rtsCard}
              onClick={() => choose(category === key ? "all" : key)}
            >
              <span>{label}</span>
              <strong>
                {count} <small>shipments · {associates} associates</small>
              </strong>
              <small className={old ? styles.overdue : undefined}>
                {old
                  ? `${old} from previous days`
                  : key === "road"
                    ? "Current-day road scans"
                    : "Awaiting station receipt"}
                {matching.some((g) => g.key.endsWith(":unassigned"))
                  ? " · includes unassigned parcels"
                  : ""}
              </small>
            </button>
          );
        })}
      </div>
      <div className={styles.toolbar}>
        <input
          aria-label="Search associate custody"
          placeholder="Find associate or shipment"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <button
          type="button"
          aria-pressed={category === "all"}
          onClick={() => choose("all")}
        >
          All
        </button>
        {(choices.includes("Previous days") ||
          periods.includes("Previous days")) && (
          <button
            type="button"
            aria-pressed={
              periods.length === 1 && periods[0] === "Previous days"
            }
            className={styles.overdue}
            onClick={() => {
              setPeriods(
                periods.length === 1 && periods[0] === "Previous days"
                  ? []
                  : ["Previous days"],
              );
              setPage(1);
            }}
          >
            Previous days
          </button>
        )}
        {(byPeriod.some((g) => g.category === "review") ||
          category === "review") && (
          <button
            type="button"
            aria-pressed={category === "review"}
            onClick={() => choose("review")}
          >
            Needs verification
          </button>
        )}
        <details>
          <summary>Pending from{periods.length ? " · selected" : ""}</summary>
          {choices.map((value) => (
            <label className={styles.preference} key={value}>
              <input
                type="checkbox"
                checked={periods.includes(value)}
                onChange={() => {
                  setPeriods(
                    periods.includes(value)
                      ? periods.filter((p) => p !== value)
                      : [...periods, value],
                  );
                  setPage(1);
                }}
              />
              {value}
            </label>
          ))}
        </details>
        {fullDetails && <button type="button" disabled={exporting || !filtered.length} onClick={() => void exportCustody()}><Download size={14} />{exporting ? "Exporting…" : "Excel · filtered"}</button>}
        {(search || category !== "all" || periods.length > 0) && (
          <button
            type="button"
            onClick={() => {
              setSearch("");
              setPeriods([]);
              choose("all");
            }}
          >
            Reset
          </button>
        )}
      </div>
      {exportError && <p role="alert" className={styles.error}>{exportError}</p>}
      {!fullDetails && <small>RTS / out-on-road IDs and tracking are visible. Excel unlocks after audit completion.</small>}
      <small>
        Does not block the audit · checked{" "}
        {when(capturedAt)} IST.
      </small>
      {filtered.slice((page - 1) * 6, page * 6).map((g) => (
        <CustodyAssociate key={g.key} group={g} station={station} fullDetails={fullDetails} onVerified={(data) => setLookups(current=>({...current,[data.trackingId]:data}))} />
      ))}
      {!filtered.length && <p>No associates match these filters.</p>}
      {filtered.length > 6 && (
        <div className={styles.pagination}>
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </button>
          <span>
            {page} / {Math.ceil(filtered.length / 6)} · {filtered.length} associate groups
          </span>
          <button
            type="button"
            disabled={page * 6 >= filtered.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
function CustodyAssociate({
  onVerified,
  group: g,
  station,
  fullDetails,
}: {
  onVerified: (data:any)=>void;
  group: ReturnType<typeof auditCustodyGroups>[number];
  station: string;
  fullDetails: boolean;
}) {
  const [expanded, setExpanded] = useState(false),
    [limit, setLimit] = useState(20),
    [tracking, setTracking] = useState<string | null>(null);
  const verified = useRef<any>(null);
  const closeTracking = () => {setTracking(null);if(verified.current){onVerified(verified.current);verified.current=null;}};
  const older = g.rows.filter((r) => r.age !== null && r.age > 0).length;
  return (
    <details
      className={`${styles.custodyRow} ${older ? styles.olderRow : ""}`}
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>
        <ChevronDown size={15} />
        <strong>{g.name}</strong>
        <span>
          {g.category === "road"
            ? "Out on road"
            : g.category === "rts"
              ? "RTS pending"
              : "Verify source"}
        </span>
        <b>{g.rows.length} shipments</b>
        {older > 0 && (
          <span className={styles.overdue}>{older} previous days · oldest scan {Math.max(...g.rows.map((r) => r.age ?? 0))}d ago</span>
        )}
      </summary>
      {expanded && (
        <div className={styles.inline}>
          {g.driverId && g.name !== g.driverId && (
            <small>Amazon ID · {g.driverId}</small>
          )}
          {g.rows.slice(0, limit).map((r) => (
            <details key={r.tid} className={styles.custodyParcel}>
              <summary>
                <span>{r.displayTid || r.tid}</span>
                <span>{r.label}</span>
                <small
                  className={
                    r.age !== null && r.age > 0 ? styles.overdue : undefined
                  }
                >
                  {r.age === null
                    ? "Date unavailable"
                    : r.age === 0
                      ? "Today"
                      : `${r.age}d since last scan`}
                </small>
              </summary>
              <p>
                {r.state} · {r.shipmentType || "Shipment type not supplied"}
                <br />
                Last source update: {when(r.updatedAt || "")} IST
                {r.custody && <><br />{r.custody.reason} · {when(r.custody.at || "")} IST</>}
              </p>
              {(fullDetails || !r.displayTid || r.displayTid === r.tid) && <button type="button" onClick={() => {if(tracking===r.tid)closeTracking();else {verified.current=null;setTracking(r.tid);}}}>{tracking === r.tid ? "Close SCC tracking" : "SCC tracking"}</button>}
              {(fullDetails || !r.displayTid || r.displayTid === r.tid) && tracking === r.tid && <div className={styles.custodyTracking}><TrackingDetailModal inline trackingId={r.tid} stationHint={station} onLookupComplete={(data) => {verified.current=data;}} onClose={closeTracking} /></div>}
            </details>
          ))}
          {g.rows.length > limit && (
            <button type="button" onClick={() => setLimit(limit + 20)}>
              Show more shipments
            </button>
          )}
          <small>
            Station receipt must be confirmed in the source; scanning here does
            not complete RTS.
          </small>
        </div>
      )}
    </details>
  );
}
function PackageDetail({
  tid,
  station,
  auditId,
}: {
  tid: string;
  station: string;
  auditId: string;
}) {
  const [data, setData] = useState<any>(null),
    [error, setError] = useState("");
  const [tracking, setTracking] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`${endpoint}/evidence?id=${auditId}&tid=${encodeURIComponent(tid)}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok || d.status !== "found")
          throw Error(
            d.error ||
              d.message ||
              "Live details unavailable. Census and scan records are retained.",
          );
        setData(d);
      })
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      });
    return () => controller.abort();
  }, [tid, station, auditId]);
  return (
    <div className={styles.detail}>
      <button type="button" onClick={() => setTracking(!tracking)}>{tracking ? "Close SCC tracking" : "SCC tracking"}</button>
      {tracking && <div className={styles.custodyTracking}><TrackingDetailModal inline trackingId={tid} stationHint={station} onClose={() => setTracking(false)} /></div>}
      {error ? <p className={styles.warning}>{error}</p> : !data ? <p>Loading shipment details…</p> : <>
      <dl>
        {[
          ["Customer", data.customerName],
          ["Contents", data.itemDescription],
          [
            "Shipment value",
            data.orderAmount == null ? null : money(data.orderAmount),
          ],
          ["Current status", data.packageStatus],
          [
            "Last update",
            data.lastUpdatedTime ? when(data.lastUpdatedTime) : null,
          ],
          ["Associate", data.driverName],
          ["Inducted", data.inductedAt ? when(data.inductedAt) : "Unverified"],
          [
            "Station receipt",
            data.stationReceivedAt
              ? when(data.stationReceivedAt)
              : "Unverified",
          ],
          ["Station ageing", data.ageBucket],
        ].map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v || "Not provided by source"}</dd>
          </div>
        ))}
      </dl>
      <details>
        <summary>Shipment history</summary>
        {data.historyComplete === false && (
          <p className={styles.warning}>
            Source history is incomplete. Latest available events are shown.
          </p>
        )}
        {(data.history || []).map((h: any, i: number) => (
          <p key={i}>
            {when(h.time)} · {h.state} · {h.reasonCode || ""} · {h.scanBy || ""}
          </p>
        ))}
      </details>
      </>}
    </div>
  );
}
