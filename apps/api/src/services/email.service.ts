import nodemailer, { type Transporter } from "nodemailer";
import { sendFiltered } from "../lib/mail-transport.js";

let _transport: Transporter | null = null;

function getTransport(): Transporter {
  if (_transport) return _transport;
  _transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST ?? "localhost",
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    auth:
      process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" }
        : undefined,
  });
  return _transport;
}

const FROM = process.env.SMTP_FROM ?? "Neusaat Avenza <noreply@localhost>";

export const EmailService = {
  /**
   * A plain message, for notifications that have no dedicated template yet.
   *
   * The purpose-built methods above stay the right choice where they exist —
   * they own their wording. This is for cases like an appeal landing, where the
   * body is assembled from live data and a template would only be a wrapper.
   */
  async send(opts: { to: string; subject: string; text: string; html?: string }): Promise<void> {
    await sendFiltered(getTransport(), {
      from: FROM,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      ...(opts.html ? { html: opts.html } : {}),
    });
  },

  async sendPasswordReset(to: string, name: string, resetUrl: string): Promise<void> {
    await sendFiltered(getTransport(), {
      from: FROM,
      to,
      subject: "Reset your Neusaat Avenza password",
      text: `Hi ${name},\n\nClick the link below to reset your password (valid for 1 hour):\n\n${resetUrl}\n\nIf you did not request this, ignore this email.\n`,
      html: `<p>Hi ${name},</p>
<p>Click the link below to reset your password <strong>(valid for 1 hour)</strong>:</p>
<p><a href="${resetUrl}">${resetUrl}</a></p>
<p>If you did not request this, ignore this email.</p>`,
    });
  },

  async sendDcrDecision(
    to: string,
    name: string,
    decision: "approved" | "rejected",
    dcrId: string,
    date: string,
    comment?: string,
  ): Promise<void> {
    const label = decision === "approved" ? "Approved ✅" : "Rejected ❌";
    const body = comment ? `\n\nReviewer comment: ${comment}` : "";
    await sendFiltered(getTransport(), {
      from: FROM,
      to,
      subject: `DCR ${label} — ${date}`,
      text: `Hi ${name},\n\nYour Daily Call Report for ${date} has been ${decision}.${body}\n\nDCR ID: ${dcrId}`,
      html: `<p>Hi ${name},</p>
<p>Your Daily Call Report for <strong>${date}</strong> has been <strong>${decision}</strong>.</p>
${comment ? `<p><em>Reviewer note: ${comment}</em></p>` : ""}
<p style="color:#888;font-size:12px">DCR ID: ${dcrId}</p>`,
    });
  },
};
