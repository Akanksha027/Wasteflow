import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Download, FileSpreadsheet, Loader2, Printer, Upload } from "lucide-react";
import { toast } from "sonner";
import { downloadQrLabels, printQrLabels, type BwgQrLabel } from "@/components/common/PrintableBwgQr";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { qk } from "@/lib/api";
import {
  MAX_IMPORT_ROWS,
  TEMPLATE_ROWS,
  buildImportRows,
  importBwgs,
  type ImportContext,
  type ImportRow,
} from "@/lib/bwg-import";
import { downloadCsv } from "@/lib/format";
import { readSpreadsheet } from "@/lib/spreadsheet";
import { cn } from "@/lib/utils";

export function BwgImportDialog({
  open,
  onOpenChange,
  context,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: ImportContext;
}) {
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ImportRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [labels, setLabels] = useState<BwgQrLabel[] | null>(null);

  const chosen = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const problems = rows.filter((r) => r.errors.length > 0).length;
  const duplicates = rows.filter((r) => r.duplicate).length;
  const unpinned = chosen.filter((r) => r.values.latitude == null).length;

  const reset = () => {
    setFileName("");
    setRows([]);
    setError(null);
    setLabels(null);
  };

  const close = (next: boolean) => {
    if (saving) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const load = async (file: File | undefined) => {
    if (!file) return;
    reset();
    setFileName(file.name);
    try {
      const found = buildImportRows(await readSpreadsheet(file), context);
      if (found.length === 0) throw new Error("No rows found below the headings.");
      if (found.length > MAX_IMPORT_ROWS) {
        throw new Error(`This file has ${found.length} rows. Upload up to ${MAX_IMPORT_ROWS} at a time.`);
      }
      setRows(found);
    } catch (err: any) {
      setError(err?.message ?? "Could not read this file.");
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const { saved, routeError } = await importBwgs(chosen);
      setLabels(saved as BwgQrLabel[]);
      toast.success(`${saved.length} dustbin${saved.length === 1 ? "" : "s"} added`);
      if (routeError) setError(`The dustbins were saved, but adding them to their routes failed: ${routeError}`);
      void qc.invalidateQueries({ queryKey: qk.bwgs });
      void qc.invalidateQueries({ queryKey: ["route_stops"] });
      void qc.invalidateQueries({ queryKey: ["route_stop_counts"] });
    } catch (err: any) {
      const denied = err?.code === "42501";
      setError(
        denied
          ? "You don't have permission to save. Sign in as Admin or Supervisor."
          : `Nothing was confirmed as saved: ${err?.message ?? "unknown error"}. It is safe to press Import again.`,
      );
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string, selected: boolean) =>
    setRows((list) => list.map((r) => (r.id === id ? { ...r, selected } : r)));

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{labels ? "Dustbins added" : "Upload dustbins from Excel or CSV"}</DialogTitle>
          <DialogDescription>
            {labels
              ? "Every dustbin has its own BWG ID and QR code. Download or print the stickers now, or later from the list."
              : "BWG IDs and QR codes are given automatically. You can check every row before anything is saved."}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {labels ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <CheckCircle2 className="size-12 text-success" />
            <p className="font-medium">
              {labels.length} saved: {labels[0]?.qr_code}
              {labels.length > 1 ? ` to ${labels[labels.length - 1]?.qr_code}` : ""}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => void printQrLabels(labels)}>
                <Printer className="size-4" /> Print stickers
              </Button>
              <Button variant="outline" onClick={() => void downloadQrLabels(labels)}>
                <Download className="size-4" /> Download stickers
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => downloadCsv("dustbin-upload-template.csv", TEMPLATE_ROWS)}>
                <FileSpreadsheet className="size-4" /> Download template
              </Button>
              <Button size="sm" variant={rows.length ? "outline" : "default"} onClick={() => fileInput.current?.click()}>
                <Upload className="size-4" /> {rows.length ? "Choose another file" : "Choose file"}
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".csv,.xlsx"
                className="hidden"
                onChange={(e) => {
                  void load(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              {fileName ? <span className="truncate text-sm text-muted-foreground">{fileName}</span> : null}
            </div>

            {rows.length === 0 ? (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                <li>Only Establishment Name is required.</li>
                <li>Paste Coordinates from Google Maps, like 13.6288, 79.4192. Rows without them can be pinned later.</li>
                <li>Use the Route Code from Routes &amp; Stops (R1, R2…) to add the dustbin as a stop.</li>
                <li>.xlsx and .csv files both work, up to {MAX_IMPORT_ROWS} rows.</li>
              </ul>
            ) : (
              <>
                <p className="text-sm">
                  <strong>{chosen.length}</strong> of {rows.length} rows will be added
                  {problems ? <span className="text-destructive"> · {problems} with errors</span> : null}
                  {duplicates ? <span> · {duplicates} possible duplicate{duplicates === 1 ? "" : "s"}</span> : null}
                  {unpinned ? <span className="text-muted-foreground"> · {unpinned} without a map pin</span> : null}
                </p>
                <div className="min-h-0 flex-1 overflow-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-10">Add</TableHead>
                        <TableHead className="w-12">Row</TableHead>
                        <TableHead>Establishment</TableHead>
                        <TableHead>Route</TableHead>
                        <TableHead>Location</TableHead>
                        <TableHead>Check</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((r) => (
                        <TableRow key={r.id} className={cn(!r.selected && "opacity-70")}>
                          <TableCell>
                            <Checkbox
                              aria-label={`Add row ${r.line}`}
                              checked={r.selected}
                              disabled={r.errors.length > 0 || saving}
                              onCheckedChange={(v) => toggle(r.id, v === true)}
                            />
                          </TableCell>
                          <TableCell className="tabular-nums text-muted-foreground">{r.line}</TableCell>
                          <TableCell>
                            <p className="font-medium">{r.values.name || "—"}</p>
                            <p className="text-xs text-muted-foreground">
                              {[r.values.category, r.values.ward && `Ward ${r.values.ward}`].filter(Boolean).join(" · ")}
                            </p>
                          </TableCell>
                          <TableCell>{r.routeCode ?? "—"}</TableCell>
                          <TableCell className="whitespace-nowrap font-mono text-xs">
                            {r.values.latitude != null && r.values.longitude != null
                              ? `${r.values.latitude.toFixed(5)}, ${r.values.longitude.toFixed(5)}`
                              : "—"}
                          </TableCell>
                          <TableCell className="text-xs">
                            {r.errors.map((m) => (
                              <p key={m} className="text-destructive">{m}</p>
                            ))}
                            {r.warnings.map((m) => (
                              <p key={m} className="text-muted-foreground">{m}</p>
                            ))}
                            {!r.errors.length && !r.warnings.length ? <span className="text-success">Ready</span> : null}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </>
        )}

        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={saving} onClick={() => close(false)}>
            {labels ? "Done" : "Cancel"}
          </Button>
          {!labels && rows.length > 0 ? (
            <Button disabled={saving || chosen.length === 0} onClick={() => void save()}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
              Import {chosen.length} dustbin{chosen.length === 1 ? "" : "s"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
