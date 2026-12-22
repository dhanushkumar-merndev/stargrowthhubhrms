// A photo as a one-page A4 PDF, so a picture of a letter or payslip can be
// added where the records are PDFs. The JPEG goes in unchanged (DCTDecode).

const A4 = { w: 595, h: 842 };
const MARGIN = 24;

export function jpegToPdf(jpeg: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  const page = width > height ? { w: A4.h, h: A4.w } : A4;
  const scale = Math.min((page.w - 2 * MARGIN) / width, (page.h - 2 * MARGIN) / height);
  const w = width * scale;
  const h = height * scale;
  const draw = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${((page.w - w) / 2).toFixed(2)} ${((page.h - h) / 2).toFixed(2)} cm /Im0 Do Q`;
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let at = 0;
  const add = (x: string | Uint8Array) => {
    const b = typeof x === "string" ? enc.encode(x) : x;
    parts.push(b);
    at += b.length;
  };
  const object = (n: number, head: string, stream?: string | Uint8Array) => {
    offsets.push(at);
    add(`${n} 0 obj\n${head}\n`);
    if (stream !== undefined) {
      add("stream\n");
      add(stream);
      add("\nendstream\n");
    }
    add("endobj\n");
  };
  add("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.w} ${page.h}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`);
  object(4, `<< /Length ${draw.length} >>`, draw);
  object(5, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  const xref = at;
  add(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`);
  add(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(at);
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}
