import { openZip } from "@/lib/zip";

/** Rows of a CSV or .xlsx file as text cells. The first worksheet is used. */
export async function readSpreadsheet(file: File): Promise<string[][]> {
  const buffer = await file.arrayBuffer();
  const head = new Uint8Array(buffer.slice(0, 4));
  if (head[0] === 0x50 && head[1] === 0x4b) return readXlsx(buffer);
  if (head[0] === 0xd0 && head[1] === 0xcf) {
    throw new Error("This is an old .xls file. In Excel choose Save As → Excel Workbook (.xlsx) or CSV, then upload that.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    text = new TextDecoder("windows-1252").decode(buffer); // Excel's plain "CSV" on Windows
  }
  return parseCsv(text);
}

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => firstLine.split(c).length;
  const sep = [",", ";", "\t"].reduce((a, b) => (count(b) > count(a) ? b : a));

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.map((r) => r.map((v) => v.trim()));
}

async function readXlsx(buffer: ArrayBuffer): Promise<string[][]> {
  const zip = openZip(buffer);
  const xml = async (path: string) => {
    const text = await zip.text(path);
    return text ? new DOMParser().parseFromString(text, "application/xml") : null;
  };
  const all = (node: Document | Element | null, tag: string) => Array.from(node?.getElementsByTagNameNS("*", tag) ?? []);
  // Phonetic guides (rPh) are not part of the visible text.
  const textOf = (node: Element) =>
    all(node, "t")
      .filter((t) => t.parentElement?.localName !== "rPh")
      .map((t) => t.textContent ?? "")
      .join("");

  const workbook = await xml("xl/workbook.xml");
  const sheets = all(workbook, "sheet");
  const sheet = sheets.find((s) => !s.getAttribute("state")) ?? sheets[0];
  const relId = Array.from(sheet?.attributes ?? []).find((a) => a.localName === "id" && a.name !== "sheetId")?.value;
  const target = all(await xml("xl/_rels/workbook.xml.rels"), "Relationship")
    .find((r) => r.getAttribute("Id") === relId)
    ?.getAttribute("Target");
  const path = !target ? "xl/worksheets/sheet1.xml" : target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  const data = await xml(path);
  if (!data) throw new Error("Could not find a worksheet in this Excel file.");
  const shared = all(await xml("xl/sharedStrings.xml"), "si").map(textOf);

  return all(data, "row").map((row) => {
    const cells: string[] = [];
    let next = 0;
    for (const c of all(row, "c")) {
      const letters = c.getAttribute("r")?.match(/^[A-Z]+/)?.[0];
      const col = letters ? [...letters].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : next;
      next = col + 1;
      const type = c.getAttribute("t");
      const value = all(c, "v")[0]?.textContent ?? "";
      let text = value;
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = textOf(c);
      else if (type === "e") text = "";
      else if (!type || type === "n") text = value && Number.isFinite(Number(value)) ? String(Number(value)) : value;
      cells[col] = text.trim();
    }
    return Array.from(cells, (v) => v ?? "");
  });
}
