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
  const n = Number.isFinite(kgValue) ? kgValue : 0;
  if (unit === "ton") {
    return String(Number((n / KG_PER_TON).toFixed(4)));
  }
  return String(Number(n.toFixed(2)));
}

function toKg(amount: string, unit: "kg" | "ton"): number {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return 0;
  return unit === "ton" ? n * KG_PER_TON : n;
}

function toDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocal(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

type EditForm = {
  trip_date: string;
  route_id: string;
  vehicle_id: string;
  driver_id: string;
  status: string;
  started_at: string;
  ended_at: string;
  wet: string;
  dry: string;
  notes: string;
};

const EMPTY_EDIT: EditForm = {
  trip_date: "",
  route_id: "",
  vehicle_id: "",
  driver_id: "",
  status: "not_started",
  started_at: "",
  ended_at: "",
  wet: "",
  dry: "",
  notes: "",
};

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
  const [form, setForm] = useState<EditForm>(EMPTY_EDIT);

  const routes = useQuery({
    queryKey: qk.routes,
    queryFn: async () => (await supabase.from("routes").select("id, route_code, name").order("route_code")).data ?? [],
  });
  const vehicles = useQuery({
    queryKey: qk.vehicles,
    queryFn: async () =>
      (await supabase.from("vehicles").select("id, vehicle_number, status, is_archived").order("vehicle_number"))
        .data ?? [],
  });
  const drivers = useQuery({
    queryKey: ["employees", "drivers"],
    queryFn: async () =>
      (
        await supabase
          .from("employees")
          .select("id, full_name, role, is_archived")
          .eq("role", "driver")
          .order("full_name")
      ).data ?? [],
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

  const vehicleOptions = useMemo(() => {
    const list = (vehicles.data ?? []).filter(
      (v: any) => (v.status === "active" && !v.is_archived) || v.id === form.vehicle_id,
    );
    if (form.vehicle_id && !list.some((v: any) => v.id === form.vehicle_id) && editing?.vehicles?.vehicle_number) {
      list.unshift({ id: form.vehicle_id, vehicle_number: editing.vehicles.vehicle_number, status: "inactive" });
    }
    return list;
  }, [vehicles.data, form.vehicle_id, editing]);

  const driverOptions = useMemo(() => {
    const list = (drivers.data ?? []).filter((d: any) => !d.is_archived || d.id === form.driver_id);
    if (form.driver_id && !list.some((d: any) => d.id === form.driver_id) && editing?.employees?.full_name) {
      list.unshift({ id: form.driver_id, full_name: editing.employees.full_name, role: "driver", is_archived: true });
    }
    return list;
  }, [drivers.data, form.driver_id, editing]);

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
      trip_date: trip.trip_date ?? "",
      route_id: trip.route_id ?? "",
      vehicle_id: trip.vehicle_id ?? "",
      driver_id: trip.driver_id ?? "",
      status: trip.status ?? "not_started",
      started_at: toDatetimeLocal(trip.started_at),
      ended_at: toDatetimeLocal(trip.ended_at),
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
        description="Past and completed collection trips. Edit any trip to update route, vehicle, driver, status, times, and waste collected."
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
                          aria-label="Edit trip"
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
          if (!v) {
            setEditing(null);
            setForm(EMPTY_EDIT);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Edit trip</DialogTitle>
            <DialogDescription>
              Update schedule details, assignment, status, times, and waste for{" "}
              <span className="font-medium text-foreground">
                {editing?.routes?.route_code ?? "this trip"}
              </span>
              . Total waste is wet + dry.
            </DialogDescription>
          </DialogHeader>

          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!editing?.id || !form.trip_date) return;
              save.mutate(
                {
                  id: editing.id,
                  values: {
                    trip_date: form.trip_date,
                    route_id: form.route_id || null,
                    vehicle_id: form.vehicle_id || null,
                    driver_id: form.driver_id || null,
                    status: form.status,
                    started_at: fromDatetimeLocal(form.started_at),
                    ended_at: fromDatetimeLocal(form.ended_at),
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
                    setForm(EMPTY_EDIT);
                  },
                },
              );
            }}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="trip-date">Date</Label>
                <Input
                  id="trip-date"
                  type="date"
                  required
                  value={form.trip_date}
                  onChange={(e) => setForm((f) => ({ ...f, trip_date: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select
                  value={form.status}
                  onValueChange={(v) => setForm((f) => ({ ...f, status: v }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="not_started">Not started</SelectItem>
                    <SelectItem value="in_progress">In progress</SelectItem>
                    <SelectItem value="completed">Completed</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Route</Label>
                <Select
                  value={form.route_id || "__none__"}
                  onValueChange={(v) => setForm((f) => ({ ...f, route_id: v === "__none__" ? "" : v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select route" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No route</SelectItem>
                    {(routes.data ?? []).map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.route_code} · {r.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Vehicle</Label>
                <Select
                  value={form.vehicle_id || "__none__"}
                  onValueChange={(v) => setForm((f) => ({ ...f, vehicle_id: v === "__none__" ? "" : v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Optional" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No vehicle</SelectItem>
                    {vehicleOptions.map((v: any) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.vehicle_number}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Driver</Label>
                <Select
                  value={form.driver_id || "__none__"}
                  onValueChange={(v) => setForm((f) => ({ ...f, driver_id: v === "__none__" ? "" : v }))}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Optional" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No driver</SelectItem>
                    {driverOptions.map((d: any) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.full_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="started-at">Started</Label>
                <Input
                  id="started-at"
                  type="datetime-local"
                  value={form.started_at}
                  onChange={(e) => setForm((f) => ({ ...f, started_at: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ended-at">Ended</Label>
                <Input
                  id="ended-at"
                  type="datetime-local"
                  value={form.ended_at}
                  onChange={(e) => setForm((f) => ({ ...f, ended_at: e.target.value }))}
                />
              </div>
            </div>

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
              <Button type="submit" disabled={save.isPending || !editing?.id || !form.trip_date}>
                {save.isPending ? "Saving…" : "Save trip"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
