import { useMemo, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarPlus, Download, Pencil } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader, LoadingRows, EmptyState } from "@/components/common/PageHeader";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { downloadCsv, formatDate, formatDateTime, kg, kgAndTonnes, todayISO } from "@/lib/format";
import { qk, useSaveRow } from "@/lib/api";

export const Route = createFileRoute("/_authenticated/trips-history")({
  head: () => ({
    meta: [
      { title: "Trips History — AR ECOSYS" },
      { name: "description", content: "Review past collection trips, kg collected, and completion status." },
    ],
  }),
  component: TripsHistoryPage,
});

const KG_PER_TON = 1000;

function addDaysISO(iso: string, days: number) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function toDisplayAmount(kgValue: number, unit: "kg" | "ton"): string {
  if (!Number.isFinite(kgValue) || kgValue === 0) return "";
  if (unit === "ton") {
    const t = kgValue / KG_PER_TON;
    return String(Number(t.toFixed(4)));
  }
  return String(Number(kgValue.toFixed(2)));
}

function toKg(amount: string, unit: "kg" | "ton"): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return 0;
  return unit === "ton" ? n * KG_PER_TON : n;
}

function TripsHistoryPage() {
  const { isManager } = useAuth();
  const today = todayISO();
  const [from, setFrom] = useState(addDaysISO(today, -30));
  const [to, setTo] = useState(today);
  const [routeId, setRouteId] = useState("all");
  const [status, setStatus] = useState("all");
  const [search, setSearch] = useState("");

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [unit, setUnit] = useState<"kg" | "ton">("kg");
  const [form, setForm] = useState({ wet: "", dry: "", notes: "" });

  const routes = useQuery({
    queryKey: qk.routes,
    queryFn: async () => (await supabase.from("routes").select("id, route_code, name").order("route_code")).data ?? [],
  });

  const trips = useQuery({
    queryKey: ["trips", "history", from, to, routeId, status],
    queryFn: async () => {
      let q = supabase
        .from("collection_trips")
        .select("*, routes(route_code, name), vehicles(vehicle_number), employees(full_name)")
        .gte("trip_date", from)
        .lte("trip_date", to)
        .order("trip_date", { ascending: false })
        .limit(500);
      if (routeId !== "all") q = q.eq("route_id", routeId);
      if (status !== "all") q = q.eq("status", status);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });

  const save = useSaveRow("collection_trips", [["trips", "history"], qk.trips]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return trips.data ?? [];
    return (trips.data ?? []).filter((t: any) =>
      [t.routes?.route_code, t.routes?.name, t.vehicles?.vehicle_number, t.employees?.full_name, t.notes]
        .some((f) => (f ?? "").toLowerCase().includes(q)),
    );
  }, [trips.data, search]);

  const totals = useMemo(() => {
    const list = filtered;
    return {
      count: list.length,
      completed: list.filter((t: any) => t.status === "completed").length,
      wet: list.reduce((a: number, t: any) => a + Number(t.wet_collected_kg ?? 0), 0),
      dry: list.reduce((a: number, t: any) => a + Number(t.dry_collected_kg ?? 0), 0),
      kg: list.reduce((a: number, t: any) => a + Number(t.total_collected_kg ?? 0), 0),
    };
  }, [filtered]);

  const wetKg = toKg(form.wet, unit);
  const dryKg = toKg(form.dry, unit);
  const totalKg = wetKg + dryKg;

  const openEdit = (trip: any) => {
    setEditing(trip);
    setUnit("kg");
    setForm({
      wet: toDisplayAmount(Number(trip.wet_collected_kg ?? 0), "kg"),
      dry: toDisplayAmount(Number(trip.dry_collected_kg ?? 0), "kg"),
      notes: trip.notes ?? "",
    });
    setOpen(true);
  };

  const switchUnit = (next: "kg" | "ton") => {
    if (next === unit) return;
    setForm((f) => ({
      ...f,
      wet: toDisplayAmount(toKg(f.wet, unit), next),
      dry: toDisplayAmount(toKg(f.dry, unit), next),
    }));
    setUnit(next);
  };

  const exportCsv = () => {
    downloadCsv(
      `trips-${from}-to-${to}.csv`,
      filtered.map((t: any) => ({
        date: t.trip_date,
        route: t.routes?.route_code ?? "",
        vehicle: t.vehicles?.vehicle_number ?? "",
        driver: t.employees?.full_name ?? "",
        status: t.status,
        wet_kg: t.wet_collected_kg ?? 0,
        dry_kg: t.dry_collected_kg ?? 0,
        total_kg: t.total_collected_kg ?? 0,
        started: t.started_at ?? "",
        ended: t.ended_at ?? "",
        notes: t.notes ?? "",
      })),
    );
  };

  return (
    <div>
      <PageHeader
        title="Trips History"
        description="Past and completed collection trips. Edit a trip to record wet, dry, and total waste collected."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={!filtered.length}>
              <Download className="size-4" /> Export CSV
            </Button>
            <Button size="sm" asChild>
              <Link to="/schedule-trips">
                <CalendarPlus className="size-4" /> Schedule trips
              </Link>
            </Button>
          </div>
        }
      />

      <Card className="mb-4">
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1.5">
            <Label>From</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>To</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Route</Label>
            <Select value={routeId} onValueChange={setRouteId}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All routes</SelectItem>
                {(routes.data ?? []).map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.route_code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="in_progress">In progress</SelectItem>
                <SelectItem value="not_started">Not started</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Search</Label>
            <Input
              placeholder="Route, vehicle, driver…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </CardContent>
      </Card>

      <div className="mb-3 flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">{totals.count}</span> trips
        </span>
        <span>
          <span className="font-semibold text-foreground">{totals.completed}</span> completed
        </span>
        <span>
          Wet <span className="font-semibold text-foreground">{kg(totals.wet, 1)}</span>
        </span>
        <span>
          Dry <span className="font-semibold text-foreground">{kg(totals.dry, 1)}</span>
        </span>
        <span>
          Total <span className="font-semibold text-foreground">{kg(totals.kg, 1)}</span>
        </span>
      </div>

      <Card>
        <CardContent className="overflow-x-auto p-0">
          {trips.isLoading ? (
            <div className="p-4">
              <LoadingRows />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="No trips in this range"
                description="Widen the dates, or schedule new trips."
                action={
                  <Button asChild size="sm">
                    <Link to="/schedule-trips">Schedule trips</Link>
                  </Button>
                }
              />
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Date</TableHead>
                  <TableHead>Route</TableHead>
                  <TableHead>Vehicle</TableHead>
                  <TableHead>Driver</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Wet</TableHead>
                  <TableHead className="text-right">Dry</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Started</TableHead>
                  <TableHead>Ended</TableHead>
                  {isManager ? <TableHead className="text-right">Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((t: any) => (
                  <TableRow key={t.id}>
                    <TableCell className="whitespace-nowrap font-medium">{formatDate(t.trip_date)}</TableCell>
                    <TableCell>
                      <span className="font-mono text-xs">{t.routes?.route_code}</span>
                      <span className="block text-xs text-muted-foreground">{t.routes?.name}</span>
                    </TableCell>
                    <TableCell>{t.vehicles?.vehicle_number ?? "—"}</TableCell>
                    <TableCell>{t.employees?.full_name ?? "—"}</TableCell>
                    <TableCell>
                      <StatusBadge status={t.status} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-xs">
                      {kgAndTonnes(t.wet_collected_kg)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-xs">
                      {kgAndTonnes(t.dry_collected_kg)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-xs font-medium">
                      {kgAndTonnes(t.total_collected_kg)}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {t.started_at ? formatDateTime(t.started_at) : "—"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {t.ended_at ? formatDateTime(t.ended_at) : "—"}
                    </TableCell>
                    {isManager ? (
                      <TableCell className="text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label="Edit collection details"
                          onClick={() => openEdit(t)}
                        >
                          <Pencil className="size-4" />
                        </Button>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) setEditing(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit collection details</DialogTitle>
            <DialogDescription>
              Record wet and dry waste for{" "}
              <span className="font-medium text-foreground">
                {editing?.routes?.route_code ?? "this trip"}
              </span>{" "}
              on {editing ? formatDate(editing.trip_date) : "—"}. Total is wet + dry.
            </DialogDescription>
          </DialogHeader>

          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!editing?.id) return;
              save.mutate(
                {
                  id: editing.id,
                  values: {
                    wet_collected_kg: wetKg,
                    dry_collected_kg: dryKg,
                    total_collected_kg: totalKg,
                    notes: form.notes.trim() || null,
                  },
                },
                {
                  onSuccess: () => {
                    setOpen(false);
                    setEditing(null);
                  },
                },
              );
            }}
          >
            <div className="space-y-1.5">
              <Label>Entry unit</Label>
              <Select value={unit} onValueChange={(v) => switchUnit(v as "kg" | "ton")}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="kg">Kilograms (kg)</SelectItem>
                  <SelectItem value="ton">Tonnes (t)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="wet">Wet waste ({unit === "ton" ? "t" : "kg"})</Label>
                <Input
                  id="wet"
                  type="number"
                  min={0}
                  step="any"
                  value={form.wet}
                  onChange={(e) => setForm((f) => ({ ...f, wet: e.target.value }))}
                  placeholder="0"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="dry">Dry waste ({unit === "ton" ? "t" : "kg"})</Label>
                <Input
                  id="dry"
                  type="number"
                  min={0}
                  step="any"
                  value={form.dry}
                  onChange={(e) => setForm((f) => ({ ...f, dry: e.target.value }))}
                  placeholder="0"
                  required
                />
              </div>
            </div>

            <div className="rounded-md border bg-muted/40 p-3 text-sm">
              Total waste collected{" "}
              <span className="font-semibold">{kgAndTonnes(totalKg)}</span>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="trip-notes">Notes (optional)</Label>
              <Input
                id="trip-notes"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Plant tip, weighbridge reading, remarks…"
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={save.isPending || !editing?.id}>
                {save.isPending ? "Saving…" : "Save collection"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
