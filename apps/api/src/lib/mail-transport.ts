import type { SendMailOptions, Transporter } from "nodemailer";

/**
 * Domains that are never mailed: reserved test/example names (RFC 2606/6761),
 * used by the demo company's logins and by wage workers' placeholder emails.
 * Mailing them only produces bounces, which hurt the sender's reputation.
 */
const RESERVED = /(\.test|\.invalid|\.example|\.localhost|@example\.(com|org|net))$/i;

function address(value: string): string {
  const match = /<([^>]+)>/.exec(value);
  return (match ? match[1] : value)!.trim();
}

export function isUndeliverable(recipient: string): boolean {
  return RESERVED.test(address(recipient));
}

type Recipients = SendMailOptions["to"];

function keep(list: Recipients): string[] {
  const all = (Array.isArray(list) ? list : list ? [list] : []).map((r) => (typeof r === "string" ? r : r.address));
  return all.filter((r) => !isUndeliverable(r));
}

/** Sends through `transport` after removing reserved recipients; sends nothing if none are left. */
export async function sendFiltered(transport: Pick<Transporter, "sendMail">, mail: SendMailOptions): Promise<unknown> {
  const to = keep(mail.to), cc = keep(mail.cc), bcc = keep(mail.bcc);
  if (to.length + cc.length + bcc.length === 0) {
    console.info("[mail] not sent: every recipient is on a reserved test domain");
    return { skipped: true };
  }
  return transport.sendMail({ ...mail, to, ...(mail.cc ? { cc } : {}), ...(mail.bcc ? { bcc } : {}) });
}
