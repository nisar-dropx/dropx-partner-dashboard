import "server-only";
import nodemailer from "nodemailer";
import { supabaseAdmin } from "@/lib/supabase-admin";
import { codReturnRecipients } from "./cod-return-mail";
import { acquireStationAuditThread } from "./station-audit-thread";

/** One outbox row per completed discrepancy audit; never automatically retry an uncertain SMTP delivery. */
export async function deliverPhysicalAuditMail(id: string, company: string) {
  if (!supabaseAdmin) throw Error("Database unavailable.");
  const db = supabaseAdmin;
  const claim = await db
    .from("ops_physical_audit_mail")
    .update({
      status: "sending",
      started_at: new Date().toISOString(),
      error: null,
    })
    .eq("audit_id", id)
    .eq("company_id", company)
    .in("status", ["pending", "blocked"])
    .select("*")
    .maybeSingle();
  if (claim.error)
    throw Error("Audit saved; notification queue is unavailable.");
  if (!claim.data) return;
  let sending = false;
  let transport: ReturnType<typeof nodemailer.createTransport> | undefined;
  let thread: Awaited<ReturnType<typeof acquireStationAuditThread>> | undefined;
  try {
    const a = await db
      .from("ops_physical_audits")
      .select("*")
      .eq("id", id)
      .eq("company_id", company)
      .single();
    if (
      a.error ||
      a.data.status !== "completed" ||
      a.data.completion?.notify !== true ||
      a.data.completion?.result !== "discrepancies"
    )
      throw Error("No opted-in discrepancy audit to notify.");
    const audit = a.data;
    const [recipients, settings] = await Promise.all([
      codReturnRecipients(company, audit.location_id),
      db
        .from("email_notification_settings")
        .select(
          "is_enabled,smtp_host,smtp_port,smtp_secure,smtp_user,smtp_pass,smtp_from,from_name",
        )
        .eq("company_id", company)
        .eq("id", true)
        .single(),
    ]);
    const smtp = settings.data;
    if (
      settings.error ||
      !smtp?.is_enabled ||
      !smtp.smtp_host ||
      !smtp.smtp_pass ||
      !smtp.smtp_from
    )
      throw Error("Company email delivery is not configured or enabled.");
    thread = await acquireStationAuditThread(
      company,
      audit.location_id,
      audit.station_code,
    );
    const all = [recipients.to, ...recipients.cc];
    const prepared = await db
      .from("ops_physical_audit_mail")
      .update({ message_id: thread.messageId, recipients: all })
      .eq("audit_id", id)
      .eq("status", "sending");
    if (prepared.error)
      throw Error("Notification receipt could not be prepared.");
    const c = audit.completion,
      s = c.summary;
    const text = [
      audit.station_code + " · Physical shipment audit",
      "Completed: " +
        new Date(audit.completed_at).toLocaleString("en-IN", {
          timeZone: "Asia/Kolkata",
        }) +
        " IST",
      "Auditor: " + audit.created_by_name,
      `Expected ${s.expected} · Scanned ${s.matched} · Missing ${s.missing.length} · Extra ${s.extra.length}`,
      `Label issues ${c.labels} · Unresolved custody ${(c.changes?.openRoutes?.length || 0) + (c.changes?.review?.length || 0)} · Movements ${c.changes?.moved?.length || 0}`,
      `Known unscanned value: INR ${s.missingValue.toFixed(2)} (${s.unknownValues} values unavailable)`,
      c.remarks,
      `View audit and download Excel / PDF: https://ops.dropxlogistics.com/physical-audit?audit=${id}`,
    ].join("\n\n");
    const port = Number(smtp.smtp_port);
    transport = nodemailer.createTransport({
      host: smtp.smtp_host,
      port,
      secure: port === 465 || (Boolean(smtp.smtp_secure) && port !== 587),
      auth: { user: smtp.smtp_user, pass: smtp.smtp_pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 25000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    sending = true;
    const receipt = await transport.sendMail({
      from: {
        name: smtp.from_name || "DropX OpsPulse",
        address: smtp.smtp_from,
      },
      to: recipients.to,
      cc: recipients.cc,
      subject: thread.subject,
      text,
      messageId: thread.messageId,
      inReplyTo: thread.inReplyTo,
      references: thread.references,
    });
    if (!all.every((email) => receipt.accepted?.map(String).includes(email)))
      throw Error(
        "Delivery to all recipients needs verification; do not resend.",
      );
    await thread.finish(thread.messageId);
    const saved = await db
      .from("ops_physical_audit_mail")
      .update({ status: "sent", sent_at: new Date().toISOString() })
      .eq("audit_id", id)
      .eq("status", "sending");
    if (saved.error)
      throw Error("Mail accepted; receipt needs verification. Do not resend.");
  } catch (e) {
    await db
      .from("ops_physical_audit_mail")
      .update({
        status: sending ? "uncertain" : "blocked",
        error: (e instanceof Error ? e.message : "Email unavailable").slice(
          0,
          400,
        ),
      })
      .eq("audit_id", id)
      .eq("status", "sending");
  } finally {
    transport?.close();
    await thread?.release();
  }
}
