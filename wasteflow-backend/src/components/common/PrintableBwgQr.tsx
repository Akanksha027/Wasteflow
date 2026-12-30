import { useEffect, useRef } from "react";
import QRCode from "qrcode";
import { makeZip } from "@/lib/zip";

export type BwgQrLabel = {
  id: string;
  name: string;
  bwg_code: string;
  qr_code: string;
  ward?: string | null;
  address?: string | null;
  routes?: { route_code?: string | null } | null;
};

export function QrCanvas({ value, size = 160 }: { value: string; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!canvas.current || !value) return;
    void QRCode.toCanvas(canvas.current, value, {
      width: size,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#111111", light: "#ffffff" },
    });
  }, [value, size]);

  return <canvas ref={canvas} aria-label={`QR code ${value}`} className="mx-auto" />;
}

const LABEL_W = 900;
const LABEL_H = 1180;
const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif";

/** Splits text into lines that fit, or null if it needs more than `maxLines`. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) line = next;
    else {
      if (!line || ctx.measureText(word).width > maxWidth) return null;
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.length <= maxLines ? lines : null;
}

/** The sticker as one image: AR ECOSYS, establishment name, QR and code. */
async function drawQrLabel(bwg: Pick<BwgQrLabel, "name" | "qr_code">): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = LABEL_W;
  canvas.height = LABEL_H;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, LABEL_W, LABEL_H);
  ctx.strokeStyle = "#bbbbbb";
  ctx.lineWidth = 3;
  ctx.strokeRect(10, 10, LABEL_W - 20, LABEL_H - 20);
  ctx.fillStyle = "#111111";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  ctx.font = `800 46px ${SANS}`;
  ctx.fillText("AR ECOSYS", LABEL_W / 2, 70);

  const room = LABEL_W - 90;
  let size = 64;
  let lines: string[] | null = null;
  for (; size >= 34 && !lines; size -= 6) {
    ctx.font = `700 ${size}px ${SANS}`;
    lines = wrapText(ctx, bwg.name, room, size <= 46 ? 3 : 2);
    if (lines) break;
  }
  if (!lines) {
    let short = bwg.name;
    while (short.length > 1 && ctx.measureText(`${short}…`).width > room) short = short.slice(0, -1);
    lines = [`${short.trim()}…`];
  }
  const lineHeight = size * 1.15;
  lines.forEach((l, i) => ctx.fillText(l, LABEL_W / 2, 180 + (i - (lines.length - 1) / 2) * lineHeight));

  const qr = document.createElement("canvas");
  await QRCode.toCanvas(qr, bwg.qr_code, {
    width: 780,
    margin: 3,
    errorCorrectionLevel: "M",
    color: { dark: "#111111", light: "#ffffff" },
  });
  ctx.drawImage(qr, (LABEL_W - 780) / 2, 265, 780, 780);

  ctx.font = "700 74px ui-monospace, Menlo, Consolas, monospace";
  ctx.fillText(bwg.qr_code, LABEL_W / 2, 1100, room);
  return canvas;
}

/** e.g. "Hotel_Udayee_International_WF-BWG-043.png" */
export function qrFileName(bwg: Pick<BwgQrLabel, "name" | "qr_code">) {
  const clean = (v: string) => v.replace(/[^\p{L}\p{M}\p{N}-]+/gu, "_").replace(/^_+|_+$/g, "");
  return `${[clean(bwg.name).slice(0, 60), clean(bwg.qr_code)].filter(Boolean).join("_")}.png`;
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function labelBlob(bwg: BwgQrLabel): Promise<Blob> {
  const canvas = await drawQrLabel(bwg);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not create the QR image"))), "image/png"),
  );
}

/** One sticker downloads as a PNG; several download together as a zip. */
export async function downloadQrLabels(bwgs: BwgQrLabel[]) {
  const [first] = bwgs;
  if (!first) return;
  if (bwgs.length === 1) {
    saveBlob(await labelBlob(first), qrFileName(first));
    return;
  }
  const files: { name: string; data: Uint8Array }[] = [];
  for (const b of bwgs) {
    files.push({ name: qrFileName(b), data: new Uint8Array(await (await labelBlob(b)).arrayBuffer()) });
  }
  saveBlob(makeZip(files), `AR_ECOSYS_QR_stickers_${bwgs.length}.zip`);
}

/** Prints the same sticker images, six to an A4 page, without the rest of the screen. */
export async function printQrLabels(bwgs: BwgQrLabel[]) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  const style = doc.createElement("style");
  style.textContent = `
    @page { size: A4; margin: 10mm; }
    body { margin: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; justify-items: center; align-content: start; }
    img { height: 88mm; width: auto; break-inside: avoid; }`;
  doc.head.appendChild(style);
  doc.title = bwgs.length === 1 ? qrFileName(bwgs[0]!).replace(/\.png$/, "") : "AR ECOSYS QR stickers";
  for (const b of bwgs) {
    const img = doc.createElement("img");
    img.alt = `${b.name} ${b.qr_code}`;
    img.src = (await drawQrLabel(b)).toDataURL("image/png");
    doc.body.appendChild(img);
    await img.decode().catch(() => undefined);
  }
  const win = frame.contentWindow!;
  win.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 500));
  win.focus();
  win.print();
}

export function BwgQrLabelCard({ bwg }: { bwg: BwgQrLabel }) {
  return (
    <div className="bwg-qr-label break-inside-avoid rounded-lg border border-black/20 bg-white p-4 text-black">
      <div className="mb-2 flex items-start justify-between gap-2 border-b border-black/10 pb-2">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-black/50">AR ECOSYS</p>
          <p className="text-sm font-bold leading-tight">{bwg.name}</p>
        </div>
        <p className="font-mono text-xs font-semibold">{bwg.bwg_code}</p>
      </div>
      <QrCanvas value={bwg.qr_code} size={148} />
      <p className="mt-2 text-center font-mono text-sm font-bold tracking-wide">{bwg.qr_code}</p>
      <p className="mt-1 text-center text-[11px] text-black/60">
        {[bwg.ward, bwg.routes?.route_code].filter(Boolean).join(" · ") || "Attach to dustbin"}
      </p>
      {bwg.address ? (
        <p className="mt-1 line-clamp-2 text-center text-[10px] text-black/50">{bwg.address}</p>
      ) : null}
    </div>
  );
}

export function PrintableBwgQrSheet({
  bwgs,
  title = "Dustbin QR Labels",
}: {
  bwgs: BwgQrLabel[];
  title?: string;
}) {
  if (!bwgs.length) {
    return <p className="text-sm text-muted-foreground">No dustbins selected for printing.</p>;
  }

  return (
    <div className="print-area space-y-4">
      <div className="no-print border-b pb-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">
          {bwgs.length} label{bwgs.length === 1 ? "" : "s"} · Print and stick on each dustbin. Drivers scan the
          code <span className="font-mono">WF-BWG-…</span>.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 print:grid-cols-2">
        {bwgs.map((b) => (
          <BwgQrLabelCard key={b.id} bwg={b} />
        ))}
      </div>
    </div>
  );
}
