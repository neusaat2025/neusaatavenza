import { HrError } from "./employees.service.js";

/**
 * Bank branch from an IFSC, as in HRMS (`bank-branches` verify-ifsc), which
 * asked Razorpay's public IFSC service. HRMS also kept a local branch table,
 * but nothing ever filled it, so only the public lookup is copied.
 *
 * Only the IFSC is sent: it names a bank branch, not a person. Answers are kept
 * in memory, because branches rarely change and HR types the same few codes.
 */
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const SOURCE = "https://ifsc.razorpay.com";
const TIMEOUT_MS = 4000;
const KEEP = 1000;

export interface BankBranch { ifsc: string; bank: string; branch: string; city: string | null; state: string | null; address: string | null }

const known = new Map<string, BankBranch | null>();

function remember(code: string, value: BankBranch | null) {
  if (known.size >= KEEP) known.delete(known.keys().next().value!);
  known.set(code, value);
}

export async function lookupIfsc(raw: string): Promise<BankBranch> {
  const code = raw.trim().toUpperCase();
  if (!IFSC_PATTERN.test(code)) throw new HrError(400, "BAD_IFSC", "An IFSC has 11 characters: 4 letters, a zero, then 6 letters or digits.");
  if (known.has(code)) {
    const hit = known.get(code);
    if (!hit) throw notFound();
    return hit;
  }
  let res: Response;
  try {
    res = await fetch(`${SOURCE}/${code}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new HrError(503, "IFSC_UNAVAILABLE", "The IFSC lookup is not answering. Type the bank and branch yourself.");
  }
  if (res.status === 404) {
    remember(code, null);
    throw notFound();
  }
  if (!res.ok) throw new HrError(503, "IFSC_UNAVAILABLE", "The IFSC lookup is not answering. Type the bank and branch yourself.");
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  if (!data || !text(data.BANK) || !text(data.BRANCH)) throw new HrError(503, "IFSC_UNAVAILABLE", "The IFSC lookup gave an answer that could not be read.");
  const branch: BankBranch = {
    ifsc: code, bank: text(data.BANK)!, branch: text(data.BRANCH)!, city: text(data.CITY), state: text(data.STATE), address: text(data.ADDRESS),
  };
  remember(code, branch);
  return branch;
}

const notFound = () => new HrError(404, "IFSC_NOT_FOUND", "No bank branch has that IFSC. Check it, or type the bank and branch yourself.");
