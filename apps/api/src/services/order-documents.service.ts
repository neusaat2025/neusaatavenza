import PDFDocument from "pdfkit";
import sharp from "sharp";
import { existsSync, readFileSync } from "node:fs";
import { prisma } from "../db.js";
import { json, orderFail } from "./order-workflow.service.js";
import type { OrderDocumentHeader } from "./order-branding.service.js";
import { quantityText,packContents,type UnitMetadata } from './product-units.js';

export type BookingDocument = {
  id: string; orderNumber?: string; revision: number; company?: string; confirmedAt: string; notes?: string | null;
  cancelled?: boolean; cancellationReason?: string | null;
  orderHeader?: OrderDocumentHeader;
  customer: { name: string; type?: string; address?: string; city?: string; phone?: string | null };
  stockist: { name: string; phone?: string | null; city?: string; address?: string | null };
  repName: string; repPhone?: string | null; totalValue: number; totalGst: number | null;
  items: Array<{ unitSnapshot?:UnitMetadata; product: { name: string; packSize?: string | number | null }; quantity: number; freeQty: number; ptr: number; discount: number; schemeDiscount: number; cgst: number | null; sgst: number | null }>;
  customLines: Array<{ name: string; pack: string; quantity: number; manufacturer?: string; notes?: string }>;
};
const money = (n: number) => `INR ${Number(n).toFixed(2)}`;
export function bookingPages(snapshot: BookingDocument): string[][] {
  const entries = snapshot.items.map(i => {
    const tax = Number(i.cgst ?? 0) + Number(i.sgst ?? 0);
    const net = i.quantity * i.ptr * (1 - (i.discount + i.schemeDiscount) / 100);
    return `${i.product.name}${packContents(i.unitSnapshot) ? ` (${packContents(i.unitSnapshot)})` : i.product.packSize ? ` (${i.product.packSize})` : ""} | Qty ${quantityText(i.quantity,i.unitSnapshot)} + ${quantityText(i.freeQty,i.unitSnapshot)} free | ${money(i.ptr)} per ${i.unitSnapshot?.quantityUnitSingular ?? i.unitSnapshot?.quantityUnit ?? 'unit'} | Disc. ${i.discount + i.schemeDiscount}% | Tax ${money(tax)} | Amount ${money(net + tax)}`;
  });
  for (const l of snapshot.customLines ?? []) entries.push(`${l.name} (${l.pack}) | Qty ${l.quantity} | To be confirmed by stockist${l.manufacturer ? ` | ${l.manufacturer}` : ""}${l.notes ? ` | ${l.notes}` : ""}`);
  const identity = snapshot.orderHeader;
  const companyName = orderDocumentCompanyName(snapshot);
  const header = [...(companyName ? [companyName] : []), ...[
    identity?.address,
    [identity?.gstin && `GSTIN: ${identity.gstin}`, identity?.cin && `CIN: ${identity.cin}`].filter(Boolean).join(" | "),
    [identity?.phone, identity?.email, identity?.website].filter(Boolean).join(" | "),
  ].filter((v): v is string => !!v), `Order ${snapshot.orderNumber ?? `SO-${snapshot.id.slice(-8).toUpperCase()}`} / revision ${snapshot.revision}`, `Confirmed: ${snapshot.confirmedAt.slice(0, 10)}`,
    `Stockist: ${snapshot.stockist.name} ${snapshot.stockist.phone ?? ""}`, `${snapshot.customer.type ?? "Customer"}: ${snapshot.customer.name}`, snapshot.customer.address || snapshot.customer.city || "", `Representative: ${snapshot.repName} ${snapshot.repPhone ?? ""}`];
  const wrap = (s: string) => s.replace(/[\r\n\t]+/g, " ").match(/.{1,88}(?:\s|$)|.{1,88}/g)?.map(v => v.trim()) ?? [s];
  // A product is one table record. Renderers constrain individual cells, so
  // wrapping the serialized row here would incorrectly create extra records.
  const groups = entries.map(e => [e]);
  groups.push([`Priced subtotal: ${money(snapshot.totalValue)}; tax: ${money(snapshot.totalGst ?? 0)}`]);
  if (snapshot.customLines?.length) groups.push(wrap(`${snapshot.customLines.length} custom line(s) awaiting quotation. This is not the complete order value.`));
  if (snapshot.notes) groups.push(wrap(`Notes: ${snapshot.notes}`));
  const pages: string[][] = [];
  // Bound every page, including unusually long addresses/names. Overflowing
  // party details remain part of the content rather than being discarded.
  const heading = header.flatMap((line, i) => i === 0 ? line.match(/.{1,55}(?:\s|$)|.{1,55}/g)?.map(v => v.trim()) ?? [line] : wrap(line));
  const repeated = heading.slice(0, 12);
  const content = [
    ...(snapshot.cancelled ? [["CANCELLED - DO NOT FULFIL", ...wrap(snapshot.cancellationReason ?? "Order cancelled")]] : []),
    ...(heading.length > 12 ? [heading.slice(12)] : []), ...groups,
  ];
  // Both adapters paginate with the same wrapped-line budget. Product rows are
  // indivisible; long cells consume more budget instead of being truncated.
  const capacity = 39;
  let body: string[] = [];
  let bodyWeight = 0;
  const flush = () => { pages.push([...repeated, "", ...body, "", "Order booking copy - not a tax invoice."]); body = []; };
  for (const group of content) {
    const groupWeight = group.reduce((total, line) => {
      const cells = tableCells(line);
      if (cells) return total + Math.max(3, 1 + Math.max(...cells.map((cell, index) =>
        wrapText(cell, [46, 14, 20, 12, 16][index]!).length)));
      return total + Math.max(2, wrapText(line, 88).length + 1);
    }, 0);
    if (body.length && bodyWeight + groupWeight > capacity) {
      flush();
      bodyWeight = 0;
    }
    body.push(...group);
    bodyWeight += groupWeight;
  }
  if (body.length || !pages.length) flush();
  return pages;
}
const FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\Nirmala.ttf",
  "/usr/share/fonts/noto/NotoSans-Regular.ttf",
  "/usr/share/fonts/noto/NotoSansTamil-Regular.ttf",
  "/usr/share/fonts/noto/NotoSansDevanagari-Regular.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
];

function documentFontPath() {
  return FONT_CANDIDATES.find(path => existsSync(path)) ?? null;
}

function documentOrderNumber(snapshot: BookingDocument) {
  return snapshot.orderNumber ?? `SO-${snapshot.id.slice(-8).toUpperCase()}`;
}

/** Preserve an explicitly blank frozen header; fall back only for legacy copies. */
export function orderDocumentCompanyName(snapshot: BookingDocument): string {
  if (snapshot.orderHeader) return snapshot.orderHeader.companyName.trim();
  return snapshot.company?.trim() || "Order booking";
}

function pageBody(lines: string[]) {
  const firstGap = lines.indexOf("");
  return lines.slice(firstGap >= 0 ? firstGap + 1 : 0).filter((line, index, all) => line || (index > 0 && index < all.length - 1));
}

function tableCells(line: string): string[] | null {
  const parts = line.split("|").map(value => value.trim());
  if (parts.length <= 1) return null;
  const priced = (parts[4] ?? "").startsWith("Tax ") &&
    (parts[5] ?? "").startsWith("Amount ");
  if (!priced) {
    return [parts[0] ?? "", parts[1] ?? "", parts.slice(2).join(" | "), "", ""];
  }
  return [
    parts[0] ?? "",
    parts[1] ?? "",
    [parts[2], parts[3]].filter(Boolean).join(" | "),
    (parts[4] ?? "").replace(/^Tax\s+/, ""),
    (parts[5] ?? "").replace(/^Amount\s+/, ""),
  ];
}

function wrapText(value: string, maxChars: number) {
  const source = value.replace(/[\r\n\t]+/g, " ").trim();
  if (!source) return [""];
  const output: string[] = [];
  let line = "";
  for (const word of source.split(/\s+/)) {
    if (word.length > maxChars) {
      if (line) { output.push(line); line = ""; }
      for (let index = 0; index < word.length; index += maxChars) {
        output.push(word.slice(index, index + maxChars));
      }
      continue;
    }
    const next = line ? `${line} ${word}` : word;
    if (next.length > maxChars) {
      output.push(line);
      line = word;
    } else line = next;
  }
  if (line) output.push(line);
  return output.length ? output : [""];
}

function drawPdfText(doc: PDFKit.PDFDocument, text: string, x: number, y: number, options: PDFKit.Mixins.TextOptions & { size?: number; color?: string } = {}) {
  const { size = 8.5, color = "#273244", ...textOptions } = options;
  doc.fontSize(size).fillColor(color).text(text, x, y, textOptions);
}

export async function bookingPdf(snapshot: BookingDocument): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 28, autoFirstPage: false, info: { Title: `${documentOrderNumber(snapshot)} booking copy`, Author: snapshot.orderHeader?.companyName ?? snapshot.company ?? "Neusaat Avenza" } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("data", b => chunks.push(b)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  const fontPath = documentFontPath();
  if (fontPath) doc.registerFont("MGDocument", fontPath);
  doc.font(fontPath ? "MGDocument" : "Helvetica");
  const pages = bookingPages(snapshot);
  const logo = documentLogo(snapshot);
  const header = snapshot.orderHeader;
  pages.forEach((lines, index) => {
    doc.addPage();
    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - 56;
    if (snapshot.cancelled) {
      doc.save().fillColor("#dc2626").opacity(0.09).fontSize(62).rotate(-28, { origin: [pageWidth / 2, 400] }).text("CANCELLED", 105, 365, { width: 390, align: "center" }).restore();
    }
    let y = 24;
    if (logo) {
      doc.image(logo, pageWidth / 2 - 72, y, { fit: [144, 42], align: "center" });
      y += 44;
    }
    const companyName = orderDocumentCompanyName(snapshot);
    if (companyName) {
      drawPdfText(doc, companyName, 28, y, { width: contentWidth, align: "center", size: 15, color: "#075f55" });
      y += 20;
    }
    for (const line of [header?.address, [header?.gstin && `GSTIN: ${header.gstin}`, header?.cin && `CIN: ${header.cin}`].filter(Boolean).join("  •  "), [header?.phone, header?.email, header?.website].filter(Boolean).join("  •  ")].filter(Boolean) as string[]) {
      drawPdfText(doc, line, 50, y, { width: pageWidth - 100, align: "center", size: 7.5 });
      y += 11;
    }
    y += 5;
    doc.roundedRect(28, y, contentWidth, 35, 5).fillAndStroke("#eef5ff", "#cbd8ea");
    drawPdfText(doc, "ORDER BOOKING COPY — NOT A TAX INVOICE", 40, y + 7, { width: 300, size: 9.5, color: "#1e40af" });
    drawPdfText(doc, documentOrderNumber(snapshot), 350, y + 6, { width: 190, align: "right", size: 12, color: "#111827" });
    drawPdfText(doc, `Booked ${snapshot.confirmedAt.slice(0, 10)}  •  Revision ${snapshot.revision}`, 350, y + 21, { width: 190, align: "right", size: 7.5 });
    y += 44;
    const partyWidth = (contentWidth - 10) / 2;
    const parties = [
      { x: 28, label: "FROM", name: snapshot.customer.name, details: [snapshot.customer.type, snapshot.customer.address || snapshot.customer.city, snapshot.customer.phone].filter(Boolean).join(" • ") },
      { x: 38 + partyWidth, label: "TO", name: snapshot.stockist.name, details: [snapshot.stockist.address || snapshot.stockist.city, snapshot.stockist.phone].filter(Boolean).join(" • ") },
    ];
    const partyHeight = Math.max(64, ...parties.map(party =>
      43 + doc.heightOfString(party.details, { width: partyWidth - 20 })));
    for (const party of parties) {
      doc.roundedRect(party.x, y, partyWidth, partyHeight, 5).fillAndStroke("#ffffff", "#d8dee8");
      drawPdfText(doc, party.label, party.x + 10, y + 8, { width: partyWidth - 20, size: 7, color: "#64748b" });
      drawPdfText(doc, party.name, party.x + 10, y + 20, { width: partyWidth - 20, size: 10, color: "#111827" });
      drawPdfText(doc, party.details, party.x + 10, y + 36, { width: partyWidth - 20, size: 7.2 });
    }
    y += partyHeight + 8;
    drawPdfText(doc, `Booked by ${snapshot.repName}${snapshot.repPhone ? ` • ${snapshot.repPhone}` : ""}`, 28, y, { width: contentWidth, size: 8 });
    y += 18;
    const body = pageBody(lines).filter(line => !line.toLowerCase().includes("not a tax invoice"));
    const widths = [204, 76, 103, 65, 91];
    const headings = ["Product / pack", "Quantity", "Rate / Disc.", "Tax", "Amount"];
    doc.rect(28, y, contentWidth, 23).fillAndStroke("#e8eef8", "#cbd5e1");
    let x = 28;
    headings.forEach((heading, column) => { drawPdfText(doc, heading, x + 5, y + 7, { width: widths[column]! - 10, size: 7.5, color: "#334155" }); x += widths[column]!; });
    y += 23;
    for (const line of body) {
      if (!line) { y += 3; continue; }
      const cells = tableCells(line);
      const height = cells
        ? Math.max(26, 10 + Math.max(...cells.map((cell, column) =>
            wrapText(cell, [46, 14, 20, 12, 16][column]!).length)) * 9)
        : Math.max(17, doc.heightOfString(line, { width: contentWidth - 12 }) + 8);
      if (y + height > 785) {
        throw new Error("Booking page layout exceeded its shared page boundary");
      }
      doc.rect(28, y, contentWidth, height).strokeColor("#e2e8f0").stroke();
      if (cells) {
        let cellX = 28;
        cells.forEach((cell, column) => {
          drawPdfText(doc, cell, cellX + 5, y + 6, {
            width: widths[column]! - 10,
            size: 7.2,
            align: column === 4 ? "right" : "left",
          });
          cellX += widths[column]!;
        });
      } else {
        drawPdfText(doc, line, 34, y + 5, { width: contentWidth - 12, size: 7.4 });
      }
      y += height;
    }
    doc.moveTo(28, 792).lineTo(pageWidth - 28, 792).strokeColor("#d8dee8").stroke();
    drawPdfText(doc, "Order booking copy — not a tax invoice", 28, 798, { width: 300, size: 7, color: "#64748b" });
    drawPdfText(doc, `Page ${index + 1} / ${pages.length}`, pageWidth - 180, 798, { width: 152, align: "right", size: 7, color: "#64748b" });
  });
  doc.end(); return done;
}
const escape = (s: string) => s.replace(/[<>&"']/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]!));
function svgTextBlock(value: string, x: number, y: number, maxChars: number,
  lineHeight: number, attributes: string) {
  return `<text x="${x}" y="${y}" ${attributes}>${wrapText(value, maxChars)
    .map((line, index) => `<tspan x="${x}" dy="${index ? lineHeight : 0}">${escape(line)}</tspan>`)
    .join("")}</text>`;
}
function documentLogo(snapshot: BookingDocument): Buffer | null {
  const value = snapshot.orderHeader?.logoDataUrl;
  return value?.startsWith("data:image/png;base64,") ? Buffer.from(value.slice(22), "base64") : null;
}
export async function bookingPng(snapshot: BookingDocument, page: number) {
  const pages = bookingPages(snapshot); if (!pages[page - 1]) orderFail(404, "Document page not found.");
  const logo = documentLogo(snapshot);
  const fontPath = documentFontPath();
  const fontFace = fontPath ? `@font-face{font-family:MGDocument;src:url(data:font/ttf;base64,${readFileSync(fontPath).toString("base64")}) format('truetype');}` : "";
  const family = fontPath ? "MGDocument" : "sans-serif";
  const identity = snapshot.orderHeader;
  const body = pageBody(pages[page - 1]!).filter(line => !line.toLowerCase().includes("not a tax invoice"));
  const fromDetails = [snapshot.customer.address || snapshot.customer.city,
    snapshot.customer.phone].filter(Boolean).join(" • ");
  const toDetails = [snapshot.stockist.address || snapshot.stockist.city,
    snapshot.stockist.phone].filter(Boolean).join(" • ");
  const partyLineCount = Math.max(wrapText(fromDetails, 54).length, wrapText(toDetails, 54).length);
  const partyHeight = Math.max(120, 102 + (partyLineCount - 1) * 18);
  const bookedByY = 310 + partyHeight + 35;
  const tableTop = bookedByY + 15;
  let rowY = tableTop + 40;
  const rows = body.map(line => {
    if (!line) { rowY += 8; return ""; }
    const cells = tableCells(line);
    if (!cells) {
      const lines = wrapText(line, 125);
      const height = Math.max(38, 18 + lines.length * 18);
      const currentY = rowY;
      rowY += height;
      return `<rect x="60" y="${currentY}" width="1070" height="${height}" fill="#fff" stroke="#e2e8f0"/>${svgTextBlock(line, 72, currentY + 24, 125, 18, 'font-size="15" fill="#334155"')}`;
    }
    const limits = [46, 14, 20, 12, 16];
    const wrapped = cells.map((cell, index) => wrapText(cell, limits[index]!));
    const height = Math.max(56, 22 + Math.max(...wrapped.map(value => value.length)) * 18);
    const currentY = rowY;
    rowY += height;
    const xs = [70, 475, 625, 830, 1120];
    return `<rect x="60" y="${currentY}" width="1070" height="${height}" fill="#fff" stroke="#e2e8f0"/>${cells.map((cell, index) =>
      svgTextBlock(cell, xs[index]!, currentY + 25, limits[index]!, 18,
        `font-size="${index >= 2 ? 12 : 14}" fill="#273244"${index === 4 ? ' text-anchor="end"' : ''}`)
    ).join("")}`;
  }).join("");
  const cancelled = snapshot.cancelled ? `<text x="595" y="900" text-anchor="middle" transform="rotate(-28 595 900)" font-size="130" font-weight="700" fill="#dc2626" opacity="0.08">CANCELLED</text>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1190" height="1684"><style>${fontFace}text{font-family:${family};}</style><rect width="100%" height="100%" fill="white"/>${cancelled}<text x="595" y="${logo ? 135 : 72}" text-anchor="middle" font-size="30" font-weight="700" fill="#075f55">${escape(orderDocumentCompanyName(snapshot))}</text><text x="595" y="${logo ? 168 : 105}" text-anchor="middle" font-size="15" fill="#334155">${escape(identity?.address ?? "")}</text><text x="595" y="${logo ? 196 : 133}" text-anchor="middle" font-size="14" fill="#475569">${escape([identity?.gstin && `GSTIN: ${identity.gstin}`, identity?.cin && `CIN: ${identity.cin}`].filter(Boolean).join("  •  "))}</text><rect x="60" y="220" width="1070" height="70" rx="12" fill="#eef5ff" stroke="#cbd8ea"/><text x="85" y="251" font-size="18" font-weight="700" fill="#1e40af">ORDER BOOKING COPY — NOT A TAX INVOICE</text><text x="1105" y="251" text-anchor="end" font-size="24" font-weight="700" fill="#111827">${escape(documentOrderNumber(snapshot))}</text><text x="1105" y="276" text-anchor="end" font-size="14" fill="#475569">Booked ${escape(snapshot.confirmedAt.slice(0, 10))} • Revision ${snapshot.revision}</text><rect x="60" y="310" width="520" height="${partyHeight}" rx="10" fill="#fff" stroke="#d8dee8"/><text x="82" y="340" font-size="13" fill="#64748b">FROM</text><text x="82" y="370" font-size="21" font-weight="700">${escape(snapshot.customer.name)}</text>${svgTextBlock(fromDetails, 82, 400, 54, 18, 'font-size="14" fill="#475569"')}<rect x="610" y="310" width="520" height="${partyHeight}" rx="10" fill="#fff" stroke="#d8dee8"/><text x="632" y="340" font-size="13" fill="#64748b">TO</text><text x="632" y="370" font-size="21" font-weight="700">${escape(snapshot.stockist.name)}</text>${svgTextBlock(toDetails, 632, 400, 54, 18, 'font-size="14" fill="#475569"')}<text x="60" y="${bookedByY}" font-size="15" fill="#334155">Booked by ${escape(snapshot.repName)}${snapshot.repPhone ? ` • ${escape(snapshot.repPhone)}` : ""}</text><rect x="60" y="${tableTop}" width="1070" height="40" fill="#e8eef8" stroke="#cbd5e1"/><text x="70" y="${tableTop + 26}" font-size="14" font-weight="700">Product / pack</text><text x="475" y="${tableTop + 26}" font-size="14" font-weight="700">Quantity</text><text x="625" y="${tableTop + 26}" font-size="14" font-weight="700">Rate / Disc.</text><text x="830" y="${tableTop + 26}" font-size="14" font-weight="700">Tax</text><text x="1120" y="${tableTop + 26}" text-anchor="end" font-size="14" font-weight="700">Amount</text>${rows}<line x1="60" y1="1600" x2="1130" y2="1600" stroke="#d8dee8"/><text x="60" y="1630" font-size="14" fill="#64748b">Order booking copy — not a tax invoice</text><text x="1130" y="1630" text-anchor="end" font-size="14" fill="#64748b">Page ${page} / ${pages.length}</text></svg>`;
  const rendered = sharp(Buffer.from(svg));
  if (logo) rendered.composite([{ input: await sharp(logo).resize({ width: 300, height: 86, fit: "inside" }).png().toBuffer(), left: 445, top: 28 }]);
  return rendered.png().toBuffer();
}
export async function shareEvent(tenantId: string, orderId: string, actorId: string, action: string, format?: string) {
  return prisma.$transaction(async db => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}:secondary:${orderId}`}))`;
    const order = await db.secondaryOrder.findFirst({ where: { id: orderId, tenantId } });
    if (!order?.confirmedSnapshot) orderFail(409, "Confirm the order before sharing.");
    const event = await db.orderShareEvent.create({ data: { tenantId, orderId, actorId, recipientId: order.stockistId, revision: order.revision, action, format } });
    if (action === "marked_shared") await db.secondaryOrder.update({ where: { id: orderId }, data: { stockistSharedRevision: order.revision, stockistSharedStatus: order.status } });
    return json(event);
  });
}
