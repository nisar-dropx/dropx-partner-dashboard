import { randomUUID } from "node:crypto";
import {
  physicalAuditAccess,
  physicalAuditHeader,
  recordPhysicalEvent,
} from "@/lib/ops-pulse/physical-audit-server";
export const dynamic = "force-dynamic";
const bucket = "ops-pulse-documents";
export async function POST(request: Request) {
  try {
    const access = await physicalAuditAccess(true, false),
      form = await request.formData(),
      id = String(form.get("id") || "");
    const audit = await physicalAuditHeader(id, access);
    if (audit.created_by !== access.auth.userId || audit.status !== "scanning")
      throw Error("Only the auditor can add evidence to an open audit.");
    const file = form.get("photo"),
      note = String(form.get("note") || "")
        .trim()
        .slice(0, 1000);
    if (
      !(file instanceof File) ||
      file.size > 3 * 1024 * 1024 ||
      file.size < 8 ||
      !note
    )
      throw Error("Add a photo up to 3 MB and a short description.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const type =
      bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        ? "image/jpeg"
        : bytes[0] === 137 &&
            bytes[1] === 80 &&
            bytes[2] === 78 &&
            bytes[3] === 71
          ? "image/png"
          : null;
    if (!type) throw Error("Use a JPEG or PNG photo.");
    const eventId = randomUUID(),
      path = `${access.auth.companyId}/physical-audits/${id}/${eventId}.${type === "image/png" ? "png" : "jpg"}`;
    const uploaded = await access.db.storage
      .from(bucket)
      .upload(path, bytes, { contentType: type, upsert: false });
    if (uploaded.error) throw Error(uploaded.error.message);
    try {
      await recordPhysicalEvent(access, id, eventId, "label", null, {
        note,
        path,
        contentType: type,
        originalName: file.name.slice(0, 160),
      });
    } catch (e) {
      await access.db.storage.from(bucket).remove([path]);
      throw e;
    }
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : "Photo could not be saved." },
      { status: 400 },
    );
  }
}
export async function GET(request: Request) {
  try {
    const access = await physicalAuditAccess(false, false),
      url = new URL(request.url),
      id = url.searchParams.get("id") || "",
      eventId = url.searchParams.get("event") || "";
    await physicalAuditHeader(id, access);
    const q = await access.db
      .from("ops_physical_audit_events")
      .select("data")
      .eq("id", eventId)
      .eq("audit_id", id)
      .eq("company_id", access.auth.companyId!)
      .eq("kind", "label")
      .maybeSingle();
    const path = q.data?.data?.path;
    if (
      q.error ||
      !path ||
      !path.startsWith(`${access.auth.companyId}/physical-audits/${id}/`)
    )
      throw Error("Photo unavailable.");
    const download = await access.db.storage.from(bucket).download(path);
    if (download.error || !download.data) throw Error("Photo unavailable.");
    return new Response(download.data, {
      headers: {
        "content-type": q.data!.data.contentType,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return new Response("Photo unavailable", { status: 403 });
  }
}
