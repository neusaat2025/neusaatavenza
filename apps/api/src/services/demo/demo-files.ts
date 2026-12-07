// Small real files for the demo company's e-Detailing items, made at build
// time so the library opens and downloads like a real company's would.
import sharp from "sharp";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A 1280x720 PNG slide with a title and a few lines. */
export async function demoSlidePng(title: string, lines: string[]): Promise<Buffer> {
  const rows = lines
    .map((l, i) => `<text x="80" y="${330 + i * 64}" font-family="Arial, sans-serif" font-size="36" fill="#134e4a">• ${esc(l)}</text>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">
    <rect width="1280" height="720" fill="#f0fdfa"/>
    <rect width="1280" height="170" fill="#0f766e"/>
    <text x="80" y="110" font-family="Arial, sans-serif" font-size="56" font-weight="bold" fill="#ffffff">${esc(title)}</text>
    ${rows}
    <text x="80" y="680" font-family="Arial, sans-serif" font-size="24" fill="#5f7c79">Demo material: not for medical use</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** A one-page A4 PDF with a title and a few lines (Helvetica, no images). */
export function demoDeckPdf(title: string, lines: string[]): Buffer {
  const pdfText = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, "-");
  const content = [
    "BT /F1 26 Tf 60 770 Td (" + pdfText(title) + ") Tj ET",
    ...lines.map((l, i) => `BT /F1 14 Tf 60 ${720 - i * 26} Td (- ${pdfText(l)}) Tj ET`),
    "BT /F1 10 Tf 60 60 Td (Demo material: not for medical use) Tj ET",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
