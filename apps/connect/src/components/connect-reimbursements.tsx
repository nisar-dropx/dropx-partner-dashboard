"use client";

import { calculateMileage, mileageLabel, mileageRates, proofKind, travelCategory, validateDays, type ProofKind, type Vehicle } from "@/lib/expense-day";
import { AlertTriangle, Check, ChevronDown, CircleDollarSign, CircleHelp, ClipboardList, Download, FileText, MapPin, Plus, ReceiptText, RotateCcw, Search, ShieldCheck, Trash2, Upload, UserRoundCheck, WalletCards, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { todayInIndia } from "@/lib/india-date";
import {
  emptyExpectedExpenses,
  EXPECTED_EXPENSE_KEYS,
  EXPENSE_PURPOSE_OPTIONS,
  type ExpectedExpenseKey,
  type ExpectedExpenses,
  purposeLabel,
  requestExpenseCategories,
  requestExpenseAmounts,
  sumExpectedExpenses
} from "@/lib/expense-request-form";
import type { AppAccount } from "./connect-profile-app";
import { ConnectDialog } from "./connect-dialog";
import { useKeepAliveRefresh } from "@/lib/use-keep-alive-refresh";
import { expensePolicyMessage, type ExpensePolicyQuote } from "@/lib/reimbursement-policy";

type Category = { id: string; code: string; name: string; show_in_expense_requests: boolean; description?: string | null; receipt_required: boolean; receipt_threshold: number; per_item_limit?: number | null; per_day_limit?: number | null };
type Station = { id: string; code: string; name: string; region?: string | null; cluster?: string | null };
type EntryFile = { file: File; proof: ProofKind };
type ExpenseItem = { mode: "" | "fare" | Vehicle; opening: string; closing: string; files: EntryFile[]; id: string; categoryId: string; expenseDate: string; merchant: string; description: string; amount: string; quantity: string };
type PreRequest = {
  id: string; request_no: string; purpose: string; purpose_code?: string | null; purpose_label?: string | null;
  estimated_amount?: number | null; trip_from?: string | null; trip_to?: string | null; notes?: string | null;
  visit_station_ids?: string[]; visit_stations?: Station[]; expected_expenses?: ExpectedExpenses;
  status: string; decision_note?: string | null; decided_at?: string | null; consumed_claim_id?: string | null; created_at: string;
  assignees: Array<{ id: string; assignee_role: string; status: string; approver_name?: string | null; decision_note?: string | null; decided_at?: string | null }>;
};
type Claim = {
  id: string; claim_no: string; claim_request_id?: string | null; purpose: string; trip_from?: string | null; trip_to?: string | null; total_claimed: number; total_approved?: number | null; status: string; return_reason?: string | null; rejection_reason?: string | null;
  submitted_at?: string | null; created_at?: string;
  items: Array<{ id: string; expense_date: string; merchant?: string | null; description: string; amount: number; approved_amount?: number | null; finance_policy_snapshot?: ExpensePolicyQuote | null; hr_expense_categories?: { id: string; name: string; code: string } | Array<{ id: string; name: string; code: string }> | null }>;
  steps: Array<{ id: string; step_order: number; step_name: string; status: string; approver_name?: string | null; decision_note?: string | null; decided_at?: string | null }>;
  events: Array<{ id: string; event_type: string; actor_name?: string | null; actor_role?: string | null; comments?: string | null; created_at: string; metadata?: Record<string, unknown> }>;
  attachments: Array<{ id: string; item_id?: string | null; file_name: string; content_type?: string | null; document_kind?: "receipt" | "supporting_approval" | null; url?: string | null }>;
  payment?: { request_no: string; status: string; approval_status?: string | null; utr_cin?: string | null; bank_status?: string | null; bank_processing_remarks?: string | null; processed_at?: string | null } | null;
};
type Payload = {
  carAllowed?: boolean;
  policyDocument?: { id: string; title: string; version_label: string; effective_from: string } | null;
  categories: Category[];
  stations: Station[];
  payout: { ready: boolean; message?: string | null };
  claims: Claim[];
  preRequests: PreRequest[];
};
type ApprovalGuide = {
  requestApproval: { label: string; approverName: string; detail: string };
  claimSteps: Array<{ order: number; kind: "manager" | "conditional" | "finance"; label: string; approverName: string; detail: string }>;
  payment: { label: string; approverName: string; detail: string };
};
type PreparedReceiptUpload = { contentType: string; fileName: string; path: string; signedUrl: string; size: number };

function uid() { return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`; }
function newItem(): ExpenseItem { return { id: uid(), mode:"", opening:"", closing:"", files:[], categoryId: "", expenseDate: todayInIndia(), merchant: "", description: "", amount: "", quantity: "" }; }
function money(value: number | string | null | undefined) { return `₹${Number(value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`; }
function dateTime(value: string) { return new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }); }
function first<T>(value: T | T[] | null | undefined) { return Array.isArray(value) ? value[0] : value; }
function statusLabel(status: string) { return status.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function amountInput(value: number) { return value > 0 ? String(value) : ""; }
function documentLabel(attachment: { document_kind?: string | null; file_name: string }) {
  return attachment.document_kind === "supporting_approval" ? "Special approval proof" : attachment.file_name === "receipts.pdf" ? "Receipt pack" : attachment.file_name;
}
// Each pick adds to the list; a file that is already picked is ignored.
function addPickedFiles(current: File[], picked: File[], limit: number) {
  return [...current, ...picked.filter((file) => !current.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified))].slice(0, limit);
}

async function responsePayload(response: Response) {
  const text = await response.text();
  if (!text) return {} as Record<string, unknown>;
  try { return JSON.parse(text) as Record<string, unknown>; }
  catch { return { error: response.ok ? "The server returned an invalid response." : `Upload failed (${response.status}).` }; }
}

function discardPreparedReceipts(account: AppAccount, paths: string[]) {
  if (!paths.length) return;
  const discard = new FormData();
  discard.set("kind", "discard_staged_receipts");
  discard.set("accountId", account.id);
  discard.set("profileType", account.profileType);
  discard.set("paths", JSON.stringify(paths));
  void fetch("/api/connect/reimbursements", { method: "POST", body: discard });
}

const receiptTypeByExtension: Record<string, string> = { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

// The merged receipt PDF can only embed JPG and PNG, so WebP is re-encoded as JPEG on the device.
// Some Android file pickers also hand over files with no MIME type, which the server would reject.
async function normaliseReceipt(file: File): Promise<File> {
  const type = file.type || receiptTypeByExtension[file.name.toLowerCase().split(".").pop() ?? ""] || "";
  if (type === "image/webp") {
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas is unavailable.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
      if (!blob) throw new Error("Conversion failed.");
      return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified });
    } catch {
      throw new Error(`Unable to read ${file.name}. Use a PDF, JPG or PNG receipt.`);
    }
  }
  return type === file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
}

async function prepareAndUploadReceipts(account: AppAccount, selected: File[]) {
  const receipts = await Promise.all(selected.map(normaliseReceipt));
  const prepare = new FormData();
  prepare.set("kind", "prepare_receipt_uploads");
  prepare.set("accountId", account.id);
  prepare.set("profileType", account.profileType);
  prepare.set("receipts", JSON.stringify(receipts.map((file) => ({
    contentType: file.type,
    fileName: file.name,
    size: file.size
  }))));
  const preparedResponse = await fetch("/api/connect/reimbursements", { method: "POST", body: prepare });
  const preparedPayload = await responsePayload(preparedResponse);
  if (!preparedResponse.ok) throw new Error(String(preparedPayload.error || "Unable to prepare receipt uploads."));
  const uploads = Array.isArray(preparedPayload.uploads) ? preparedPayload.uploads as PreparedReceiptUpload[] : [];
  if (uploads.length !== receipts.length) throw new Error("Unable to prepare every receipt upload.");

  try {
    for (let index = 0; index < uploads.length; index += 1) {
      const body = new FormData();
      body.append("cacheControl", "3600");
      body.append("", receipts[index]);
      const response = await fetch(uploads[index].signedUrl, {
        method: "PUT",
        headers: { "x-upsert": "false" },
        body
      });
      if (!response.ok) throw new Error(`Unable to upload ${receipts[index].name}. Please retry.`);
    }
    return uploads.map(({ contentType, fileName, path, size }) => ({ contentType, fileName, path, size }));
  } catch (error) {
    discardPreparedReceipts(account, uploads.map((upload) => upload.path));
    throw error;
  }
}

export function ConnectReimbursements({ account, active = true }: { account: AppAccount; active?: boolean }) {
  const { markLoaded, setReload } = useKeepAliveRefresh(active);
  const [data, setData] = useState<Payload | null>(null);
  const [tab, setTab] = useState<"requests" | "claims">("requests");
  const [purposeCode, setPurposeCode] = useState("");
  const [notes, setNotes] = useState("");
  const [tripFrom, setTripFrom] = useState("");
  const [tripTo, setTripTo] = useState("");
  const [selectedStationIds, setSelectedStationIds] = useState<string[]>([]);
  const [stationQuery, setStationQuery] = useState("");
  const [stationPickerOpen, setStationPickerOpen] = useState(false);
  const [expectedExpenses, setExpectedExpenses] = useState<ExpectedExpenses>(emptyExpectedExpenses());
  const [purpose, setPurpose] = useState("");
  const [items, setItems] = useState<ExpenseItem[]>([newItem()]);
  const [removedDocuments, setRemovedDocuments] = useState<string[]>([]);
  const [receipts, setReceipts] = useState<File[]>([]);
  const [supportingDocuments, setSupportingDocuments] = useState<File[]>([]);
  const [keepExistingDocuments, setKeepExistingDocuments] = useState(true);
  const [selectedRequestId, setSelectedRequestId] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editingClaimId, setEditingClaimId] = useState<string | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<{ kind: "pre_request" | "claim"; id: string } | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [policyQuotes, setPolicyQuotes] = useState<ExpensePolicyQuote[]>([]);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState("");
  const [guideOpen, setGuideOpen] = useState(false);
  const [guide, setGuide] = useState<ApprovalGuide | null>(null);
  const [guideLoading, setGuideLoading] = useState(false);

  const load = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ accountId: account.id, profileType: account.profileType });
      const response = await fetch(`/api/connect/reimbursements?${query}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load expense requests.");
      setData({
        ...payload,
        stations: payload.stations ?? [],
        preRequests: payload.preRequests ?? []
      });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to load expense requests."); }
    finally { if (!background) setLoading(false); markLoaded(); }
  }, [account.id, account.profileType, markLoaded]);
  setReload(() => load(true));

  useEffect(() => { void load(); }, [load]);

  const quoteInput = JSON.stringify(tab === "claims"
    ? items.filter(item => item.categoryId && item.expenseDate).map(item => ({ id: item.id, categoryId: item.categoryId, expenseDate: item.expenseDate, amount: Number(item.amount) > 0 ? Number(item.amount) : 0.01, quantity: item.quantity ? Number(item.quantity) : null }))
    : []);
  useEffect(() => {
    const controller = new AbortController();
    setPolicyError("");
    if (quoteInput === "[]") { setPolicyQuotes([]); setPolicyLoading(false); return; }
    setPolicyLoading(true);
    const timer = setTimeout(async () => {
      try {
        const form = new FormData();
        form.set("kind", "policy_quote"); form.set("accountId", account.id); form.set("profileType", account.profileType);
        form.set("items", quoteInput);
        if (editingClaimId && tab === "claims") form.set("claimId", editingClaimId);
        const response = await fetch("/api/connect/reimbursements", { method: "POST", body: form, signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || "Policy check unavailable.");
        if (!controller.signal.aborted) setPolicyQuotes(payload.quotes ?? []);
      } catch (error) { if (!controller.signal.aborted) setPolicyError(error instanceof Error ? error.message : "Policy check unavailable."); }
      finally { if (!controller.signal.aborted) setPolicyLoading(false); }
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [account.id, account.profileType, quoteInput, editingClaimId, tab]);

  const claimableRequests = useMemo(
    () => (data?.preRequests ?? []).filter((request) => request.status === "approved" && !request.consumed_claim_id),
    [data?.preRequests]
  );
  const total = useMemo(() => items.reduce((sum, item) => sum + (Number(item.amount) || 0), 0), [items]);
  const selectedRequest = useMemo(
    () => claimableRequests.find((request) => request.id === selectedRequestId) ?? null,
    [claimableRequests, selectedRequestId]
  );
  const estimateCategories = useMemo(() => requestExpenseCategories(data?.categories ?? []), [data?.categories]);
  const visibleExpectedExpenses = useMemo(() => requestExpenseAmounts(expectedExpenses, estimateCategories), [expectedExpenses, estimateCategories]);
  const estimatedTotal = useMemo(() => sumExpectedExpenses(visibleExpectedExpenses), [visibleExpectedExpenses]);
  const editingClaim = useMemo(
    () => (editingClaimId ? data?.claims.find((claim) => claim.id === editingClaimId) ?? null : null),
    [data?.claims, editingClaimId]
  );
  const existingDocuments = editingClaim?.attachments ?? [];
  const retained = existingDocuments.filter(file => keepExistingDocuments && !removedDocuments.includes(file.id)
    && (!file.item_id || items.some(i => i.id === file.item_id && (proofKind(file.file_name) === "bill" || i.mode === "bike" || i.mode === "car"))));
  const dayFiles = items.flatMap(item => item.files.map(entry => ({...entry,itemId:item.id})));
  const today = todayInIndia();
  const selectedStations = useMemo(
    () => (data?.stations ?? []).filter((station) => selectedStationIds.includes(station.id)),
    [data?.stations, selectedStationIds]
  );
  const filteredStations = useMemo(() => {
    const query = stationQuery.trim().toLowerCase();
    return (data?.stations ?? []).filter((station) => {
      if (selectedStationIds.includes(station.id)) return false;
      if (!query) return true;
      return [station.code, station.name, station.region, station.cluster]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(query));
    }).slice(0, 40);
  }, [data?.stations, selectedStationIds, stationQuery]);
  const remarksRequired = purposeCode === "other";
  const canSubmitRequest = Boolean(
    purposeCode
    && selectedStationIds.length
    && estimatedTotal > 0
    && (!remarksRequired || notes.trim().length >= 3)
  );

  function changeItem(id: string, changes: Partial<ExpenseItem>) {
    setItems(current => current.map(item => {
      if (item.id !== id) return item;
      const next = {...item,...changes};
      if (next.mode === "bike" || next.mode === "car") {
        try {
          const trip = calculateMileage(next.mode,next.opening,next.closing);
          next.amount = String(trip.amount);
          next.quantity = String(trip.distance);
        } catch { next.amount = ""; next.quantity = ""; }
      }
      return next;
    }));
  }

  function setExpectedAmount(key: ExpectedExpenseKey, raw: string) {
    const amount = Number(raw);
    setExpectedExpenses((current) => ({
      ...current,
      [key]: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : 0
    }));
  }

  function toggleStation(id: string) {
    setSelectedStationIds((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]);
    setStationQuery("");
    setStationPickerOpen(false);
  }

  function resetRequestForm() {
    setPurposeCode("");
    setNotes("");
    setTripFrom("");
    setTripTo("");
    setSelectedStationIds([]);
    setStationQuery("");
    setExpectedExpenses(emptyExpectedExpenses());
  }

  function startClaimFromRequest(request: PreRequest) {
    setSelectedRequestId(request.id);
    setPurpose(request.purpose_label || request.purpose);
    setTripFrom(request.trip_from ?? "");
    setTripTo(request.trip_to ?? "");
    setItems([{...newItem(),expenseDate:request.trip_from || today}]);
    setReceipts([]);
    setRemovedDocuments([]);
    setSupportingDocuments([]);
    setEditingClaimId(null);
    setTab("claims");
    setNotice("Complete expense lines and attach receipts for the approved request.");
  }

  function openWithdrawModal(kind: "pre_request" | "claim", id: string) {
    setWithdrawTarget({ kind, id });
    setWithdrawReason("");
    setError("");
  }

  function closeWithdrawModal() {
    if (saving) return;
    setWithdrawTarget(null);
    setWithdrawReason("");
  }

  async function openApprovalGuide() {
    setGuideOpen(true);
    if (guide || guideLoading) return;
    setGuideLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({
        kind: "approval_guide",
        accountId: account.id,
        profileType: account.profileType
      });
      const response = await fetch(`/api/connect/reimbursements?${query}`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to load your approval route.");
      setGuide(payload.guide ?? null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load your approval route.");
      setGuideOpen(false);
    } finally {
      setGuideLoading(false);
    }
  }

  async function confirmWithdraw(event: FormEvent) {
    event.preventDefault();
    if (!withdrawTarget) return;
    const reason = withdrawReason.trim();
    if (reason.length < 3) {
      setError(`Enter a short reason (at least 3 characters) to withdraw this ${withdrawTarget.kind === "claim" ? "claim" : "request"}.`);
      return;
    }
    setSaving(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/connect/reimbursements", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accountId: account.id,
          profileType: account.profileType,
          kind: withdrawTarget.kind,
          action: "withdrawn",
          ...(withdrawTarget.kind === "claim"
            ? { claimId: withdrawTarget.id }
            : { requestId: withdrawTarget.id }),
          note: reason
        })
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || `Unable to withdraw ${withdrawTarget.kind === "claim" ? "claim" : "request"}.`);
      setNotice(payload.notice || (withdrawTarget.kind === "claim" ? "Claim withdrawn." : "Request withdrawn."));
      setExpanded(null);
      setWithdrawTarget(null);
      setWithdrawReason("");
      await load();
    } catch (reasonValue) { setError(reasonValue instanceof Error ? reasonValue.message : "Unable to withdraw."); }
    finally { setSaving(false); }
  }

  async function submitRequest(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!canSubmitRequest) throw new Error("Complete the required expense request fields.");
      const form = new FormData();
      form.set("kind", "pre_request");
      form.set("accountId", account.id);
      form.set("profileType", account.profileType);
      form.set("purposeCode", purposeCode);
      form.set("notes", notes);
      form.set("estimatedAmount", String(estimatedTotal));
      form.set("tripFrom", tripFrom);
      form.set("tripTo", tripTo);
      form.set("visitStationIds", JSON.stringify(selectedStationIds));
      form.set("expectedExpenses", JSON.stringify(visibleExpectedExpenses));
      const response = await fetch("/api/connect/reimbursements", { method: "POST", body: form });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Unable to submit request.");
      setNotice(payload.notice);
      resetRequestForm();
      await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to submit request."); }
    finally { setSaving(false); }
  }

  async function submitClaim(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError(""); setNotice("");
    try {
      if (!editingClaimId && !selectedRequestId) throw new Error("Select an approved request before submitting a claim.");
      validateDays(items.map(item => ({
        expenseDate:item.expenseDate, mileage:item.mode === "bike" || item.mode === "car" ? calculateMileage(item.mode,item.opening,item.closing) : undefined
      })),tripFrom,tripTo);
      for (const item of items) {
        if (data?.categories.find(c => c.id === item.categoryId)?.code === "FOOD" && !item.files.some(f => f.proof === "bill")
          && !retained.some(f => f.item_id === item.id && proofKind(f.file_name) === "bill"))
          throw new Error(`Attach the food bill for ${item.expenseDate} on that entry.`);
      }
      if (dayFiles.length > 100) throw new Error("Attach up to 100 files across expense entries.");
      if (items.some((item) => item.expenseDate > today)) throw new Error("An expense date cannot be in the future. Correct the date on each expense line.");
      const uploadedReceipts: Array<Awaited<ReturnType<typeof prepareAndUploadReceipts>>[number] & {itemId?:string; proof?:ProofKind}> = [];
      let uploadedSupporting: Awaited<ReturnType<typeof prepareAndUploadReceipts>> = [];
      try {
        for (let start=0; start<dayFiles.length; start+=20) {
          const batch = dayFiles.slice(start,start+20);
          const uploaded = await prepareAndUploadReceipts(account,batch.map(entry => entry.file));
          uploadedReceipts.push(...uploaded.map((file,i) => ({...file,itemId:batch[i].itemId,proof:batch[i].proof})));
        }
        if (receipts.length) uploadedReceipts.push(...await prepareAndUploadReceipts(account,receipts));
        uploadedSupporting = supportingDocuments.length ? await prepareAndUploadReceipts(account, supportingDocuments) : [];
      } catch (reason) {
        discardPreparedReceipts(account, uploadedReceipts.map((receipt) => receipt.path));
        throw reason;
      }
      const form = new FormData();
      form.set("kind", "claim");
      form.set("accountId", account.id);
      form.set("profileType", account.profileType);
      form.set("purpose", purpose);
      form.set("tripFrom", tripFrom);
      form.set("tripTo", tripTo);
      form.set("claimRequestId", selectedRequestId);
      if (editingClaimId) form.set("claimId", editingClaimId);
      form.set("items", JSON.stringify(items.map(({ files: _files,...item }) => ({ ...item, amount: Number(item.amount) }))));
      form.set("removedDocuments", JSON.stringify(removedDocuments));
      form.set("uploadedReceipts", JSON.stringify(uploadedReceipts));
      form.set("uploadedSupportingDocuments", JSON.stringify(uploadedSupporting));
      if (editingClaimId && keepExistingDocuments) form.set("keepExistingDocuments", "1");
      const response = await fetch("/api/connect/reimbursements", { method: "POST", body: form });
      const payload = await responsePayload(response);
      if (!response.ok) {
        discardPreparedReceipts(account, [...uploadedReceipts, ...uploadedSupporting].map((receipt) => receipt.path));
        throw new Error(String(payload.error || "Unable to submit claim."));
      }
      setNotice(String(payload.notice || "Claim submitted."));
      setPurpose(""); setTripFrom(""); setTripTo(""); setItems([newItem()]); setReceipts([]); setSupportingDocuments([]); setSelectedRequestId(""); setEditingClaimId(null);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to submit claim.");
      window.setTimeout(() => document.getElementById("dx-expense-claim-feedback")?.scrollIntoView({ behavior: "smooth", block: "center" }), 0);
    }
    finally { setSaving(false); }
  }

  function correctReturnedClaim(claim: Claim) {
    setEditingClaimId(claim.id);
    setSelectedRequestId(claim.claim_request_id ?? "");
    setPurpose(claim.purpose);
    setTripFrom(claim.trip_from ?? "");
    setTripTo(claim.trip_to ?? "");
    setItems(claim.items.map((item) => ({
      id: item.id,
      mode: item.finance_policy_snapshot?.mileage?.vehicle || "",
      opening: String(item.finance_policy_snapshot?.mileage?.opening ?? ""),
      closing: String(item.finance_policy_snapshot?.mileage?.closing ?? ""),
      files: [],
      categoryId: first(item.hr_expense_categories)?.id ?? "",
      expenseDate: item.expense_date,
      merchant: item.finance_policy_snapshot?.mileage ? "" : item.merchant ?? "",
      description: item.description,
      quantity: first(item.hr_expense_categories)?.code === "FOOD" ? "1" : item.finance_policy_snapshot?.quantity ? String(item.finance_policy_snapshot.quantity) : "",
      amount: String(item.amount)
    })));
    setReceipts([]);
    setRemovedDocuments([]);
    setSupportingDocuments([]);
    setKeepExistingDocuments(true);
    setExpanded(null);
    setTab("claims");
    setNotice("Review each date, choose the travel type and attach each food bill. Existing trip documents are kept by default.");
  }

  return <section className="dx-expenses">
    <header className="dx-page-intro">
      <small>Payments</small>
      <h1>Expense requests</h1>
      <p>Obtain manager approval before incurring any business expense. Submit the actual reimbursement claim with bills only after the approved expense occurs.</p>
      <button className="dx-expense-guide-trigger" onClick={() => void openApprovalGuide()} type="button"><CircleHelp /> How approvals work for me</button>
    </header>
    {data?.policyDocument ? <section className="dx-expense-card" aria-label="Business travel policy">
      <div className="dx-expense-card-head"><div><h2>{data.policyDocument.title}</h2><p className="dx-expense-help">{data.policyDocument.version_label} · Effective {data.policyDocument.effective_from} · Published by Finance</p></div></div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        <a className="dx-small-action" href={`/api/connect/reimbursements?kind=policy_document&accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`} target="_blank" rel="noopener noreferrer"><FileText /> View policy</a>
        <a className="dx-small-action" href={`/api/connect/reimbursements?kind=policy_document&download=1&accountId=${encodeURIComponent(account.id)}&profileType=${encodeURIComponent(account.profileType)}`}><Download /> Download PDF</a>
      </div>
    </section> : null}
    {error && (loading || tab !== "claims") ? <div className="dx-alert error">{error}</div> : null}
    {notice && (loading || tab !== "claims") ? <div className="dx-alert success">{notice}</div> : null}
    {data && !data.payout.ready ? <div className="dx-alert warning">{data.payout.message} You can still raise a request; bank details are required before claim submission.</div> : null}

    <nav className="dx-expense-tabs">
      <button className={tab === "requests" ? "active" : ""} onClick={() => setTab("requests")} type="button">
        Requests <b>{data?.preRequests.length ?? 0}</b>
      </button>
      <button className={tab === "claims" ? "active" : ""} onClick={() => setTab("claims")} type="button">
        Claims <b>{data?.claims.length ?? 0}</b>
      </button>
    </nav>

    {loading ? <div className="dx-loader"><span /><small>Loading expense requests…</small></div> : null}

    {!loading && tab === "requests" ? <>
      <form className="dx-expense-form" onSubmit={submitRequest}>
        <aside className="dx-expense-prior-approval-notice" role="note">
          <AlertTriangle aria-hidden="true" />
          <span>
            <strong>Approval is required before spending</strong>
            <small>Submit this request and obtain manager approval before booking, travelling, purchasing, or incurring any expense. Do not raise an expense request after the expense has already been incurred.</small>
          </span>
        </aside>
        <section className="dx-expense-card dx-expense-request-card">
          <div className="dx-expense-request-hero">
            <span>
              <small>Prior approval</small>
              <h2>New expense request</h2>
              <p>Submit the planned visit and estimated spend for manager approval before booking, travelling, purchasing, or spending.</p>
            </span>
            <em>{money(estimatedTotal)}</em>
          </div>

          <label className="dx-expense-field">
            Purpose
            <select onChange={(event) => setPurposeCode(event.target.value)} required value={purposeCode}>
              <option value="">Select purpose</option>
              {EXPENSE_PURPOSE_OPTIONS.map((option) => (
                <option key={option.code} value={option.code}>{option.label}</option>
              ))}
            </select>
          </label>

          <div className="dx-expense-field">
            <span className="dx-expense-field-label">Visiting station / location</span>
            {selectedStations.length ? (
              <div className="dx-station-chips">
                {selectedStations.map((station) => (
                  <button className="dx-station-chip" key={station.id} onClick={() => toggleStation(station.id)} type="button">
                    <MapPin />
                    <span>{station.code}</span>
                    <small>{station.name}</small>
                    <X />
                  </button>
                ))}
              </div>
            ) : null}
            <div className={`dx-station-picker${stationPickerOpen ? " open" : ""}`}>
              <label className="dx-station-search">
                <Search />
                <input
                  onBlur={() => window.setTimeout(() => setStationPickerOpen(false), 120)}
                  onChange={(event) => { setStationQuery(event.target.value); setStationPickerOpen(true); }}
                  onFocus={() => setStationPickerOpen(true)}
                  placeholder={selectedStations.length ? "Add another station" : "Search KOZD, KGQA, TLPA…"}
                  value={stationQuery}
                />
              </label>
              {stationPickerOpen ? (
                <div className="dx-station-results">
                  {filteredStations.length ? filteredStations.map((station) => (
                    <button key={station.id} onMouseDown={(event) => event.preventDefault()} onClick={() => toggleStation(station.id)} type="button">
                      <strong>{station.code}</strong>
                      <span>{station.name}</span>
                      <small>{[station.cluster, station.region].filter(Boolean).join(" · ") || "Active station"}</small>
                    </button>
                  )) : <p>No matching active stations.</p>}
                </div>
              ) : null}
            </div>
            <small className="dx-expense-hint">Select one or more active stations for this visit.</small>
          </div>

          <div className="dx-expense-dates">
            <label className="dx-expense-field">Visit from<input onChange={(event) => setTripFrom(event.target.value)} type="date" value={tripFrom} /></label>
            <label className="dx-expense-field">Visit to<input min={tripFrom || undefined} onChange={(event) => setTripTo(event.target.value)} type="date" value={tripTo} /></label>
          </div>

          <label className="dx-expense-field">
            Business justification / remarks
            <small>{remarksRequired ? "Required for Other purpose" : "Optional context for approvers"}</small>
            <textarea
              maxLength={1000}
              minLength={remarksRequired ? 3 : undefined}
              onChange={(event) => setNotes(event.target.value)}
              placeholder={remarksRequired ? "Describe the other purpose clearly" : "Why is this visit needed?"}
              required={remarksRequired}
              rows={3}
              value={notes}
            />
          </label>

          <div className="dx-expense-breakdown">
            <header>
              <div>
                <h3>Expected expense</h3>
                <p>Enter estimated amounts (₹).</p>
              </div>
            </header>
            <div className="dx-expense-breakdown-grid">
              {estimateCategories.map((head) => ({ key: head.id, label: head.name })).map((entry) => (
                <label key={entry.key}>
                  {entry.label}
                  <input
                    inputMode="decimal"
                    min="0"
                    onChange={(event) => setExpectedAmount(entry.key, event.target.value)}
                    placeholder="0.00"
                    step="0.01"
                    type="number"
                    value={amountInput(expectedExpenses[entry.key])}
                  />
                </label>
              ))}
            </div>
            {!estimateCategories.length ? <p className="dx-expense-help">No expense categories are available. Contact Finance.</p> : null}
            <div className="dx-expense-total-row">
              <span>Total estimated amount</span>
              <b>{money(estimatedTotal)}</b>
            </div>
          </div>
        </section>
        <button className="dx-save" disabled={saving || !canSubmitRequest} type="submit">
          {saving ? "Submitting…" : "Submit request"}
        </button>
      </form>

      <div className="dx-expense-list">
        {data?.preRequests.length ? data.preRequests.map((request) => (
          <article className="dx-expense-claim" key={request.id}>
            <button className="dx-expense-claim-head" onClick={() => setExpanded((current) => current === request.id ? null : request.id)} type="button">
              <span>
                <small>{request.request_no}</small>
                <strong>{request.purpose_label || purposeLabel(request.purpose_code, request.purpose)}</strong>
                <em>{statusLabel(request.status)}</em>
              </span>
              <b>{request.estimated_amount != null ? money(request.estimated_amount) : "—"}</b>
              <ChevronDown className={expanded === request.id ? "open" : ""} />
            </button>
            {expanded === request.id ? <div className="dx-expense-claim-body">
              <section>
                <h3>Request</h3>
                <div className="dx-expense-row">
                  <span>
                    <strong>{request.trip_from || request.trip_to ? `${request.trip_from || "—"} → ${request.trip_to || "—"}` : "No visit dates"}</strong>
                    <small>Raised {dateTime(request.created_at)}</small>
                    {request.visit_stations?.length ? (
                      <p className="dx-station-inline">{request.visit_stations.map((station) => station.code).join(" + ")}</p>
                    ) : null}
                    {request.notes ? <p>{request.notes}</p> : null}
                    {request.decision_note ? <p>{request.decision_note}</p> : null}
                  </span>
                </div>
                {request.expected_expenses ? (
                  <div className="dx-expense-mini-breakdown">
                    {Object.keys(request.expected_expenses).map(key => ({ key, label: data?.categories.find(head => head.id === key)?.name ?? EXPECTED_EXPENSE_KEYS.find(entry => entry.key === key)?.label ?? "Expense head (archived)" })).filter((entry) => Number(request.expected_expenses?.[entry.key] ?? 0) > 0).map((entry) => (
                      <span key={entry.key}><small>{entry.label}</small><b>{money(request.expected_expenses?.[entry.key])}</b></span>
                    ))}
                  </div>
                ) : null}
              </section>
              <section>
                <h3>Assignees</h3>
                {request.assignees.length ? request.assignees.map((assignee) => (
                  <div className="dx-expense-row" key={assignee.id}>
                    <span>
                      <strong>{assignee.approver_name || "Approver"}</strong>
                      <small>{statusLabel(assignee.assignee_role)} · {statusLabel(assignee.status)}{assignee.decided_at ? ` · ${dateTime(assignee.decided_at)}` : ""}</small>
                    </span>
                  </div>
                )) : <p className="dx-expense-help">Directly approved.</p>}
              </section>
              {request.status === "approved" && !request.consumed_claim_id ? (
                <button className="dx-save" onClick={() => startClaimFromRequest(request)} type="button"><ReceiptText /> Submit claim</button>
              ) : null}
              {request.status === "pending" ? (
                <button className="dx-small-action danger" disabled={saving} onClick={() => openWithdrawModal("pre_request", request.id)} type="button"><RotateCcw /> Withdraw request</button>
              ) : null}
              {request.consumed_claim_id ? <p className="dx-expense-help">Claim already submitted for this request.</p> : null}
            </div> : null}
          </article>
        )) : <div className="dx-empty"><ReceiptText /><strong>No expense requests yet</strong><small>Raise a request to get prior approval before submitting the claim.</small></div>}
      </div>
    </> : null}

    {!loading && tab === "claims" ? <>
      {(claimableRequests.length || editingClaimId) ? <form className="dx-expense-form" onSubmit={submitClaim}>
        {editingClaimId ? <div className="dx-alert warning">You are correcting a returned claim. Previous decisions remain in the audit timeline.{editingClaim?.return_reason ? <><br /><strong>Returned because:</strong> {editingClaim.return_reason}</> : null}</div> : null}
        <section className="dx-expense-summary">
          <div><ReceiptText /><span><small>Report total</small><strong>{money(total)}</strong></span></div>
          <div><FileText /><span><small>Documents</small><strong>{receipts.length + dayFiles.length + supportingDocuments.length + retained.length}</strong></span></div>
        </section>
        <section className="dx-expense-card">
          <h2>Claim against approved request</h2>
          {!editingClaimId ? (
            <label>Approved request
              <select onChange={(event) => {
                const request = claimableRequests.find((entry) => entry.id === event.target.value);
                setSelectedRequestId(event.target.value);
                if (request) {
                  setPurpose(request.purpose_label || request.purpose);
                  setTripFrom(request.trip_from ?? "");
                  setTripTo(request.trip_to ?? "");
                }
              }} required value={selectedRequestId}>
                <option value="">Select approved request</option>
                {claimableRequests.map((request) => (
                  <option key={request.id} value={request.id}>{request.request_no} · {request.purpose_label || request.purpose}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label>Purpose<textarea maxLength={500} onChange={(event) => setPurpose(event.target.value)} required rows={3} value={purpose} /></label>
          <div className="dx-expense-dates">
            <label>Visit from<input onChange={(event) => setTripFrom(event.target.value)} type="date" value={tripFrom} /></label>
            <label>Visit to<input min={tripFrom || undefined} onChange={(event) => setTripTo(event.target.value)} type="date" value={tripTo} /></label>
          </div>
          {selectedRequest ? <p className="dx-expense-help">Linked request {selectedRequest.request_no}. Attach each bill to the expense it covers.</p> : null}
        </section>
        <section className="dx-expense-card">
          <header>
            <div><h2>Expense lines</h2><p>Add a separate entry for each date and category. Enter food bills by day and one odometer pair per mileage day.</p></div>
            <button className="dx-small-action" onClick={() => setItems(current => [...current, {...newItem(),expenseDate:current.at(-1)?.expenseDate || tripFrom || today}])} type="button"><Plus /> Add line</button>
          </header>
          <div className="dx-expense-lines">{items.map((item, index) => {
            const category = data?.categories.find((entry) => entry.id === item.categoryId);
            const quote = policyQuotes.find((line) => line.id === item.id && line.category_id === item.categoryId);
            const driving = item.mode === "bike" || item.mode === "car";
            const food = category?.code === "FOOD";
            const multiDay = !food && !driving && quote?.limit_basis === "per_day";
            const attached = existingDocuments.filter(file => file.item_id === item.id);
            return <article key={item.id}>
              <header>
                <strong>#{index + 1}</strong>
                <span>{category?.name ?? "Select category"}</span>
                <em>{money(item.amount)}</em>
                {items.length > 1 ? <button aria-label="Remove expense line" onClick={() => setItems((current) => current.filter((entry) => entry.id !== item.id))} type="button"><Trash2 /></button> : null}
              </header>
              <div className="dx-expense-line-grid">
                <label>Category<select onChange={(event) => changeItem(item.id, { categoryId: event.target.value, mode:"", opening:"",closing:"",quantity: "", amount: driving ? "" : item.amount, files:item.files.filter(f=>f.proof === "bill") })} required value={item.categoryId}><option value="">Select</option>{data?.categories.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
                <label>{multiDay ? "First date" : "Date"}<input max={today} onChange={(event) => changeItem(item.id, { expenseDate: event.target.value })} required type="date" value={item.expenseDate} /></label>
                {travelCategory(category?.code) && <label>Travel type<select required value={item.mode} onChange={event => changeItem(item.id,{
                  mode:event.target.value as ExpenseItem["mode"],quantity:"",amount:event.target.value === "fare" && !driving ? item.amount : "",opening:"",closing:"",files:item.files.filter(f => f.proof === "bill")
                })}>
                  <option value="">Choose travel type</option>
                  <option value="bike">Own bike · ₹{mileageRates.bike}/km</option>
                  {data?.carAllowed && <option value="car">Own car · ₹{mileageRates.car}/km</option>}
                  <option value="fare">Other travel · tickets or fares only</option>
                </select></label>}
                {item.mode === "fare" && <small className="wide">Use tickets or transport receipts here. Personal fuel must be claimed through vehicle mileage.</small>}
                {driving && <>
                  <label>Opening km<input type="number" inputMode="decimal" min="0" step="0.001" required value={item.opening} onChange={e=>changeItem(item.id,{opening:e.target.value})}/></label>
                  <label>Closing km<input type="number" inputMode="decimal" min="0" step="0.001" required value={item.closing} onChange={e=>changeItem(item.id,{closing:e.target.value})}/></label>
                  <output className="wide dx-trip-result" aria-live="polite">{item.quantity ? `${item.quantity} km × ₹${mileageRates[item.mode as Vehicle]} = ${money(item.amount)}` : item.opening && item.closing ? "Check readings. Closing km must exceed opening km." : "Enter both readings to calculate reimbursement."}</output>
                </>}
                {!driving && <label>Amount<input min="0.01" onChange={(event) => changeItem(item.id, { amount: event.target.value })} required step="0.01" type="number" value={item.amount} /></label>}
                {multiDay ? <label>Days / nights<input min="1" max="31" step="1" type="number" inputMode="numeric" value={item.quantity || "1"} onChange={event => changeItem(item.id, { quantity: event.target.value })} /></label> : null}
                {!driving && quote?.limit_basis === "per_km" ? <label>Distance (km)<input min="0.001" max="100000" step="0.001" type="number" inputMode="decimal" required value={item.quantity} onChange={event => changeItem(item.id, { quantity: event.target.value })} /></label> : null}
                {!driving && <label>Merchant<input maxLength={160} onChange={(event) => changeItem(item.id, { merchant: event.target.value })} placeholder="Vendor / hotel" value={item.merchant} /></label>}
                <label className="wide">Description<input maxLength={500} onChange={(event) => changeItem(item.id, { description: event.target.value })} placeholder="What was this expense for?" required value={item.description} /></label>
              </div>
              {category && <div className="dx-line-files">
                {(driving ? ["opening","closing"] as const : ["bill"] as const).map(proof => <label key={proof}>
                  {proof === "bill" ? food ? "Food bills · required" : "Bills for this entry" : proof === "opening" ? "Opening photo · optional" : "Closing photo · optional"}
                  <input type="file" multiple={proof === "bill"} accept={proof === "bill" ? "image/jpeg,image/png,image/webp,application/pdf" : "image/jpeg,image/png,image/webp"} onChange={event=>{
                    const files = Array.from(event.target.files ?? []);
                    event.target.value = "";
                    if (!files.length) return;
                    if (files.some(f => f.size > 10485760 || !f.size)) {setError("Choose non-empty files up to 10 MB each."); return;}
                    changeItem(item.id,{files:[...item.files.filter(f=> proof === "bill" || f.proof !== proof),...files.map(file=>({file,proof}))]});
                    if (proof !== "bill") setRemovedDocuments(prev => [...prev,...attached.filter(f=>proofKind(f.file_name)===proof).map(f=>f.id)]);
                  }}/>
                </label>)}
                {item.files.map(({file,proof},i)=><div className="dx-line-file" key={i}><span>{proof} · {file.name}</span><button type="button" onClick={()=>changeItem(item.id,{files:item.files.filter((_,n)=>n!==i)})}>Remove</button></div>)}
                {attached.map(file => <div className="dx-line-file" key={file.id}>
                  <a href={file.url || undefined} target="_blank" rel="noreferrer">{file.file_name}</a>
                  {keepExistingDocuments && <button type="button" onClick={()=>setRemovedDocuments(old=>old.includes(file.id)?old.filter(id=>id!==file.id):[...old,file.id])}>{removedDocuments.includes(file.id) ? "Undo removal" : "Remove"}</button>}
                </div>)}
              </div>}
              {category ? <p role="status" className="dx-expense-help">{policyLoading ? "Checking Finance policy…" : quote ? expensePolicyMessage(quote) : "Policy check unavailable. Submission will be checked by the server."}</p> : null}
            </article>;
          })}</div>
          {policyError ? <p role="alert" className="dx-alert warning">{policyError}</p> : null}
          {policyQuotes.some(line => line.excess_amount > 0) ? <p className="dx-alert warning">Bill total {money(total)} · Maximum payable {money(policyQuotes.reduce((sum,line)=>sum+Number(line.eligible_amount),0))}{policyQuotes.some(line => line.special_approver_user_id) ? " subject to special approval. Your full bill amount is retained." : ". The excess will not be reimbursed."}</p> : null}
        </section>
        <section className="dx-expense-card">
          <h2>Other documents</h2>
          <p className="dx-expense-help">For documents covering the whole trip. Add food bills and odometer photos on the individual entries above.</p>
          {editingClaimId && existingDocuments.length ? <>
            <ul className="dx-expense-file-list">{existingDocuments.filter(a=>!a.item_id).map((attachment) => <li key={attachment.id}>
              <FileText /><span>{documentLabel(attachment)}</span><small>{keepExistingDocuments ? "Attached" : "Will be replaced"}</small>
              {attachment.url ? <a aria-label={`View ${documentLabel(attachment)}`} href={attachment.url} rel="noreferrer" target="_blank"><Download /></a> : <i />}
            </li>)}</ul>
            <label className="dx-expense-keep-documents">
              <input checked={keepExistingDocuments} onChange={(event) => setKeepExistingDocuments(event.target.checked)} type="checkbox" />
              <span>Keep the documents already attached<small>Untick to replace all previous documents, including line attachments.</small></span>
            </label>
          </> : null}
          <label className="dx-expense-upload">
            <Upload />
            <span><strong>Add trip documents · optional</strong><small>PDF, JPG, PNG, WebP · max 10 MB each</small></span>
            <input accept="application/pdf,image/jpeg,image/png,image/webp" multiple onChange={(event) => {
              // The input is cleared so the same file can be picked again after removal.
              const picked = Array.from(event.target.files ?? []);
              event.target.value = "";
              setReceipts((current) => addPickedFiles(current, picked, 20));
            }} type="file" />
          </label>
          {receipts.length ? <ul className="dx-expense-file-list">{receipts.map((file, index) => <li key={`${file.name}-${file.size}-${file.lastModified}`}><FileText /><span>{file.name}</span><small>{Math.ceil(file.size / 1024)} KB</small><button aria-label={`Remove ${file.name}`} onClick={() => setReceipts((current) => current.filter((_, position) => position !== index))} type="button"><X /></button></li>)}</ul> : null}
        </section>
        <section className="dx-expense-card">
          <h2>Special approval proof</h2>
          <p className="dx-expense-help">Optional. If an expense is above your policy limit, attach the approval you received — for example a print of the approval email. Finance reviews it as a separate document before deciding the payable amount.</p>
          <label className="dx-expense-upload">
            <Upload />
            <span><strong>Add approval email or letter</strong><small>PDF, JPG, PNG, WebP · max 10 MB each</small></span>
            <input accept="application/pdf,image/jpeg,image/png,image/webp" multiple onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              event.target.value = "";
              setSupportingDocuments((current) => addPickedFiles(current, picked, 10));
            }} type="file" />
          </label>
          {supportingDocuments.length ? <ul className="dx-expense-file-list">{supportingDocuments.map((file, index) => <li key={`${file.name}-${file.size}-${file.lastModified}`}><FileText /><span>{file.name}</span><small>{Math.ceil(file.size / 1024)} KB</small><button aria-label={`Remove ${file.name}`} onClick={() => setSupportingDocuments((current) => current.filter((_, position) => position !== index))} type="button"><X /></button></li>)}</ul> : null}
        </section>
        <div id="dx-expense-claim-feedback" aria-live="polite">
          {error ? <div className="dx-alert error">{error}</div> : null}
          {notice ? <div className="dx-alert success">{notice}</div> : null}
        </div>
        <button className="dx-save" disabled={saving || total <= 0 || !data?.payout.ready || (!editingClaimId && !selectedRequestId)} type="submit">
          {saving ? "Uploading receipts…" : `${editingClaimId ? "Resubmit" : "Submit"} ${money(total)} claim`}
        </button>
      </form> : <div className="dx-alert warning">Approve an expense request first, then return here to submit the claim with receipts.</div>}

      <div className="dx-expense-list">{data?.claims.length ? data.claims.map((claim) => <article className="dx-expense-claim" key={claim.id}>
        <button className="dx-expense-claim-head" onClick={() => setExpanded((current) => current === claim.id ? null : claim.id)} type="button">
          <span><small>{claim.claim_no}</small><strong>{claim.purpose}</strong><em>{statusLabel(claim.status)}</em></span>
          <b>{money(claim.total_approved ?? claim.total_claimed)}</b>
          <ChevronDown className={expanded === claim.id ? "open" : ""} />
        </button>
        {expanded === claim.id ? <div className="dx-expense-claim-body">
          {claim.return_reason ? <p className="dx-alert warning"><strong>Return reason:</strong> {claim.return_reason}</p> : null}
          {claim.rejection_reason ? <p className="dx-alert warning"><strong>Rejection reason:</strong> {claim.rejection_reason}</p> : null}
          <section>
            <h3>Items</h3>
            {claim.items.map((item) => <div className="dx-expense-row" key={item.id}>
              <span>
                <strong>{first(item.hr_expense_categories)?.name ?? "Expense"}</strong>
                <small>{item.expense_date}{Number(item.finance_policy_snapshot?.days) > 1 ? ` · ${item.finance_policy_snapshot?.days} days / nights` : ""} · {item.finance_policy_snapshot?.mileage ? mileageLabel(item.finance_policy_snapshot.mileage) : item.merchant || item.description}</small>
                {claim.attachments.filter(a=>a.item_id===item.id).map(a=><a key={a.id} href={a.url || undefined} target="_blank" rel="noreferrer">{a.file_name}</a>)}
                {Number(item.approved_amount ?? item.amount) < Number(item.amount) ? <small>Claimed {money(item.amount)}</small> : null}
                {item.finance_policy_snapshot ? <small>{expensePolicyMessage(item.finance_policy_snapshot)}</small> : null}
              </span>
              <b>{money(item.approved_amount ?? item.amount)}</b>
            </div>)}
            {claim.attachments.filter((attachment) => !attachment.item_id && attachment.url).map((attachment) => (
              <a href={attachment.url ?? "#"} key={attachment.id} rel="noreferrer" target="_blank"><FileText /> {documentLabel(attachment)}</a>
            ))}
          </section>
          <section>
            <h3>Tracking</h3>
            <div className="dx-expense-timeline">
              <div>
                <i><ReceiptText /></i>
                <span>
                  <strong>Submitted</strong>
                  <small>{dateTime(claim.submitted_at || claim.created_at || "")}</small>
                </span>
              </div>
              {claim.steps.map((step) => (
                <div key={step.id}>
                  <i>{step.status === "rejected" ? <X /> : step.status === "returned" ? <RotateCcw /> : step.status === "pending" || step.status === "waiting" ? <ClipboardList /> : <Check />}</i>
                  <span>
                    <strong>{step.approver_name ? `${step.approver_name} · ${step.step_name}` : step.step_name}</strong>
                    <small>{statusLabel(step.status)}{step.decided_at ? ` · ${dateTime(step.decided_at)}` : ""}{step.decision_note ? ` · ${step.decision_note}` : ""}</small>
                  </span>
                </div>
              ))}
            </div>
          </section>
          {claim.payment ? <section className="dx-payment-track">
            <h3>Payment</h3>
            <div>
              <span><small>Request</small><strong>{claim.payment.request_no}</strong></span>
              <span><small>Status</small><strong>{statusLabel(claim.payment.status)}</strong></span>
              <span><small>UTR / CIN</small><strong>{claim.payment.utr_cin || "Pending"}</strong></span>
              <span><small>Bank status</small><strong>{claim.payment.bank_status || "Pending"}</strong></span>
            </div>
            {claim.payment.bank_processing_remarks ? <p>{claim.payment.bank_processing_remarks}</p> : null}
          </section> : null}
          {claim.status === "returned" ? <button className="dx-save" onClick={() => correctReturnedClaim(claim)} type="button"><RotateCcw /> Correct and resubmit</button> : null}
          {claim.status === "pending_approval" || claim.status === "returned" ? (
            <button className="dx-small-action danger" disabled={saving} onClick={() => openWithdrawModal("claim", claim.id)} type="button"><RotateCcw /> Withdraw claim</button>
          ) : null}
        </div> : null}
      </article>) : <div className="dx-empty"><ReceiptText /><strong>No claims yet</strong><small>Approved requests become claims once receipts are submitted.</small></div>}</div>
    </> : null}

    {withdrawTarget ? (
      <div className="dx-advance-modal" role="presentation">
        <button aria-label="Close" className="backdrop" onClick={closeWithdrawModal} type="button" />
        <form aria-labelledby="dx-reimbursement-withdraw-title" aria-modal="true" onSubmit={confirmWithdraw} role="dialog">
          <header>
            <h2 id="dx-reimbursement-withdraw-title">{withdrawTarget.kind === "claim" ? "Withdraw claim?" : "Withdraw request?"}</h2>
            <button aria-label="Close" disabled={saving} onClick={closeWithdrawModal} type="button"><X /></button>
          </header>
          <p className="dx-expense-help">
            {withdrawTarget.kind === "claim"
              ? "Approvers will no longer see this claim, and uploaded receipt files will be deleted from storage."
              : "Approvers will no longer see this request. You can raise a new one later if needed."}
          </p>
          <label>Reason
            <textarea
              autoFocus
              maxLength={500}
              minLength={3}
              onChange={(event) => setWithdrawReason(event.target.value)}
              placeholder={withdrawTarget.kind === "claim" ? "Why are you withdrawing this claim?" : "Why are you withdrawing this request?"}
              required
              rows={4}
              value={withdrawReason}
            />
          </label>
          <button className="submit" disabled={saving || withdrawReason.trim().length < 3} type="submit">
            {saving ? "Withdrawing…" : "Confirm withdrawal"}
          </button>
        </form>
      </div>
    ) : null}

    {guideOpen ? (
      <ConnectDialog className="dx-expense-guide-dialog" eyebrow="Your configured route" onClose={() => setGuideOpen(false)} title="How expense approvals work">
        {guideLoading ? <div className="dx-loader"><span /><small>Resolving your approvers…</small></div> : null}
        {guide ? <div className="dx-expense-guide">
          <p className="dx-expense-guide-intro">This is your current route from People reporting lines and Finance policy. It is resolved live when you submit.</p>
          <section>
            <header><UserRoundCheck /><span><small>Before spending</small><strong>{guide.requestApproval.label}</strong></span></header>
            <div><b>{guide.requestApproval.approverName}</b><p>{guide.requestApproval.detail}</p></div>
          </section>
          <section>
            <header><ShieldCheck /><span><small>After the expense</small><strong>Reimbursement claim</strong></span></header>
            <ol>
              {guide.claimSteps.map((step) => <li className={step.kind} key={`${step.kind}-${step.order}-${step.approverName}`}>
                <i>{step.order}</i>
                <span><small>{step.label}</small><b>{step.approverName}</b><p>{step.detail}</p></span>
              </li>)}
            </ol>
          </section>
          <section className="payment">
            <header><WalletCards /><span><small>Released only by Finance</small><strong>{guide.payment.label}</strong></span></header>
            <div><b>{guide.payment.approverName}</b><p>{guide.payment.detail}</p></div>
          </section>
          <aside><CircleDollarSign /><span><strong>What Finance checks</strong><small>Every expense head, receipt, claimed amount, applicable limit, payable amount, and policy exception—before the claim can enter Payment Processing.</small></span></aside>
        </div> : null}
      </ConnectDialog>
    ) : null}
  </section>;
}
