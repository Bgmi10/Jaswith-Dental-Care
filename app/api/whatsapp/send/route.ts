import { NextRequest, NextResponse } from "next/server";
import prisma from "@/prisma";
import { requireAdmin } from "../../../lib/adminGuard";
import {
  getStatus,
  sendText,
  sendDocument,
  thanksMessage,
  reminderMessage,
  invoiceMessage,
  WaError,
} from "../../../lib/whatsapp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type SendType = "THANKS" | "REMINDER" | "INVOICE";

// Shown as a warning in the preview if the same thing was sent recently (minutes)
const DUPLICATE_WINDOW_MIN: Record<SendType, number> = {
  THANKS: 360,
  REMINDER: 120,
  INVOICE: 10,
};

// WhatsApp limits a document caption to 1024 characters
const MAX_LEN: Record<SendType, number> = {
  THANKS: 4000,
  REMINDER: 4000,
  INVOICE: 1024,
};

class HttpError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Built = {
  entityType: string;
  to: string;
  phone: string;
  message: string;
  attachmentName: string | null;
};

const fullName = (p: { firstName: string; lastName: string | null }) =>
  [p.firstName, p.lastName].filter(Boolean).join(" ");

/** Loads the record and builds the default message. No restrictions on dates or statuses. */
async function build(type: SendType, id: string): Promise<Built> {
  if (type === "THANKS") {
    const patient = await prisma.patient.findUnique({ where: { id } });
    if (!patient) throw new HttpError("Patient not found", 404);
    if (!patient.phone) throw new HttpError("This patient has no phone number");
    const clinic = await prisma.clinic.findUnique({ where: { id: patient.clinicId } });
    const to = fullName(patient);

    return {
      entityType: "Patient",
      to,
      phone: patient.phone,
      message: thanksMessage(to, clinic?.name || "Jaswith Dental Care"),
      attachmentName: null,
    };
  }

  if (type === "REMINDER") {
    const appt = await prisma.appointment.findUnique({
      where: { id },
      include: { patient: true, clinic: true },
    });
    if (!appt) throw new HttpError("Appointment not found", 404);

    const phone = appt.patient?.phone || appt.phone;
    if (!phone) throw new HttpError("No phone number on this appointment");
    const to = appt.patient ? fullName(appt.patient) : appt.patientName;

    return {
      entityType: "Appointment",
      to,
      phone,
      message: reminderMessage({
        patientName: to,
        clinic: appt.clinic.name,
        date: appt.date,
        time: appt.time,
        reason: appt.reason || appt.treatment,
        address: appt.clinic.address,
        mapsUrl: appt.clinic.mapsUrl,
      }),
      attachmentName: null,
    };
  }

  // INVOICE
  const invoice = await prisma.invoice.findUnique({
    where: { id },
    include: { patient: true, clinic: true, payments: true },
  });
  if (!invoice) throw new HttpError("Bill not found", 404);
  if (!invoice.patient.phone) throw new HttpError("This patient has no phone number");

  const to = fullName(invoice.patient);
  const paid = invoice.payments.reduce((s, p) => s + Number(p.amount), 0);

  return {
    entityType: "Invoice",
    to,
    phone: invoice.patient.phone,
    message: invoiceMessage({
      patientName: to,
      clinic: invoice.clinic.name,
      invoiceNumber: invoice.invoiceNumber,
      total: Number(invoice.total),
      paid,
    }),
    attachmentName: `Invoice-${invoice.invoiceNumber}.pdf`,
  };
}

/** Never throws: if the audit table is missing we just skip the warning. */
async function recentWarning(type: SendType, id: string): Promise<string | null> {
  try {
    const recent = await prisma.auditLog.findFirst({
      where: {
        action: `WHATSAPP_${type}`,
        entityId: id,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MIN[type] * 60_000) },
      },
      orderBy: { createdAt: "desc" },
    });
    if (!recent) return null;

    const mins = Math.max(1, Math.round((Date.now() - recent.createdAt.getTime()) / 60_000));
    const ago = mins < 60 ? `${mins} minute(s)` : `${Math.round(mins / 60)} hour(s)`;
    return `This message was already sent ${ago} ago.`;
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  if (!(await requireAdmin())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const type = body.type as SendType;
    const id = String(body.id || "");
    const isPreview = Boolean(body.preview);

    if (!["THANKS", "REMINDER", "INVOICE"].includes(type) || !id) {
      throw new HttpError("Invalid request");
    }

    /* ---------------- PREVIEW: return the default message, send nothing ---------------- */
    if (isPreview) {
      const built = await build(type, id);
      return NextResponse.json({
        preview: true,
        to: built.to,
        phone: built.phone,
        message: built.message,
        attachmentName: built.attachmentName,
        maxLength: MAX_LEN[type],
        warning: await recentWarning(type, id),
      });
    }

    /* ---------------- SEND ---------------- */
    const status = await getStatus();
    if (status.state === "offline") {
      throw new HttpError(
        "WhatsApp service is not reachable. Please contact the administrator.",
        503,
        "OFFLINE"
      );
    }
    if (status.state !== "ready") {
      throw new HttpError(
        "WhatsApp is not linked. Open the WhatsApp tab and scan the QR code first.",
        409,
        "NOT_CONNECTED"
      );
    }

    const built = await build(type, id);

    // Use the staff-edited text if provided, otherwise the default
    let message = built.message;
    if (typeof body.message === "string") {
      message = body.message.trim();
      if (!message) throw new HttpError("Message cannot be empty");
      if (message.length > MAX_LEN[type]) {
        throw new HttpError(
          `Message is too long (max ${MAX_LEN[type]} characters${
            type === "INVOICE" ? " when a PDF is attached" : ""
          }).`
        );
      }
    }

    if (type === "INVOICE") {
      // Reuse your existing PDF route, forwarding the admin's cookie.
      const origin = process.env.APP_INTERNAL_URL || new URL(req.url).origin;
      const pdfRes = await fetch(`${origin}/api/invoices/${id}/pdf`, {
        headers: { cookie: req.headers.get("cookie") || "" },
        cache: "no-store",
      });
      if (!pdfRes.ok) throw new HttpError("Could not generate the invoice PDF", 502);

      const buf = Buffer.from(await pdfRes.arrayBuffer());
      if (buf.length < 100 || buf.subarray(0, 4).toString() !== "%PDF") {
        throw new HttpError("The invoice PDF came back invalid", 502);
      }

      await sendDocument(built.phone, message, built.attachmentName || "Invoice.pdf", buf.toString("base64"));
    } else {
      await sendText(built.phone, message);
    }

    // Record it (non-fatal if this fails)
    try {
      await prisma.auditLog.create({
        data: {
          action: `WHATSAPP_${type}`,
          entityType: built.entityType,
          entityId: id,
          metadata: {
            to: built.to,
            phone: built.phone,
            sentFrom: status.me?.number ?? null,
            edited: message !== built.message,
          },
        },
      });
    } catch (e) {
      console.error("audit log failed:", e);
    }

    return NextResponse.json({ ok: true, to: built.to });
  } catch (e) {
    if (e instanceof HttpError || e instanceof WaError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status || 500 });
    }
    console.error("whatsapp send error:", e);
    return NextResponse.json({ error: "Failed to send message" }, { status: 500 });
  }
}