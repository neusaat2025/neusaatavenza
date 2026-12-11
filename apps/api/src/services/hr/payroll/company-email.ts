import type { SendMailOptions } from "nodemailer";
import { EmailService } from "../../email.service.js";
import { companyInfo } from "./payslips.service.js";

/**
 * Payroll, wage and tax emails carry the company's own identity (2026-12-11):
 * the subject starts with its name, the email opens with its logo and name, and
 * it is shown as sent by "<company> via Neusaat Avenza". The name and logo are
 * the ones on its payslips and order documents (`companyInfo`).
 *
 * The logo goes as an inline image (`cid:`), not a data URL, which Gmail and
 * Outlook block. A saved logo that is not a real PNG or JPEG is left out.
 */

type Attachment = NonNullable<SendMailOptions["attachments"]>[number];

export const LOGO_CID = "company-logo@avenza";

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function imageType(logo: Buffer | null): "image/png" | "image/jpeg" | null {
  if (!logo || logo.length < 4) return null;
  if (logo[0] === 0x89 && logo[1] === 0x50 && logo[2] === 0x4e && logo[3] === 0x47) return "image/png";
  if (logo[0] === 0xff && logo[1] === 0xd8 && logo[2] === 0xff) return "image/jpeg";
  return null;
}

export interface CompanyEmail {
  tenantId: string; to: string; subject: string; text: string; html: string;
  attachments?: Attachment[];
}

/** Sends `mail` framed with the company's name and logo. */
export async function sendCompanyEmail(mail: CompanyEmail): Promise<void> {
  const company = await companyInfo(mail.tenantId);
  const type = imageType(company.logo);
  const logo: Attachment[] = type ? [{ filename: type === "image/png" ? "logo.png" : "logo.jpg", content: company.logo!, contentType: type, cid: LOGO_CID }] : [];
  const header =
    `<div style="text-align:center;margin:0 0 20px">` +
    (type ? `<img src="cid:${LOGO_CID}" alt="" style="max-height:64px;max-width:220px"><br>` : "") +
    `<span style="font-size:17px;font-weight:bold">${escapeHtml(company.name)}</span></div>`;
  const attachments = [...logo, ...(mail.attachments ?? [])];
  await EmailService.send({
    to: mail.to,
    subject: `${company.name}: ${mail.subject}`,
    text: `${company.name}\n\n${mail.text}`,
    html: header + mail.html,
    fromName: company.name,
    ...(attachments.length ? { attachments } : {}),
  });
}
