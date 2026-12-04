import { useCallback, useMemo, useState } from "react";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { CalendarPlus, Download, Pencil, Trash2 } from "lucide-react";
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
import { qk, useDeleteRow, useSaveRow } from "@/lib/api";
import { MultiSelect, type MultiSelectOption } from "@/components/common/MultiSelect";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { tripDriverIds, tripHasFilter, tripRouteIds, tripVehicleIds } from "@/lib/trips";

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
  route_ids: string[];
  vehicle_ids: string[];
  driver_ids: string[];
  status: string;
  started_at: string;
  ended_at: string;
  wet: string;
  dry: string;
  notes: string;
};

const EMPTY_EDIT: EditForm = {
  trip_date: "",
  route_ids: [],
  vehicle_ids: [],
  driver_ids: [],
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
  const [deleting, setDeleting] = useState<any>(null);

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
      if (routeId !== "all") q = q.or(tripHasFilter("route", routeId));
      if (status !== "all") q = q.eq("status", status);
      const { data, error } = await q;
      if (error) throw error;
      return data ?? [];
    },
  });

  const routeById = useMemo(() => new Map((routes.data ?? []).map((r) => [r.id, r])), [routes.data]);
  const vehicleById = useMemo(() => new Map((vehicles.data ?? []).map((v: any) => [v.id, v])), [vehicles.data]);
  const driverById = useMemo(() => new Map((drivers.data ?? []).map((d: any) => [d.id, d])), [drivers.data]);

  /** Display names for a trip's routes / vehicles / drivers (falls back to the joined primary row). */
  const tripLabels = useCallback(
    (t: any) => {
      const pick = (ids: string[], get: (id: string) => string | undefined, fallback?: string | null) => {
        const out = ids.map(get).filter((x): x is string => !!x);
        return out.length ? out : fallback ? [fallback] : [];
      };
      return {
        routes: pick(tripRouteIds(t), (id) => routeById.get(id)?.route_code, t.routes?.route_code),
        routeNames: pick(tripRouteIds(t), (id) => routeById.get(id)?.name ?? undefined, t.routes?.name),
        vehicles: pick(tripVehicleIds(t), (id) => vehicleById.get(id)?.vehicle_number, t.vehicles?.vehicle_number),
        drivers: pick(tripDriverIds(t), (id) => driverById.get(id)?.full_name, t.employees?.full_name),
      };
    },
    [routeById, vehicleById, driverById],
  );

  const save = useSaveRow("collection_trips", [["trips", "history"], qk.trips]);
  const remove = useDeleteRow("collection_trips", [["trips"], qk.trips, ["dashboard"]]);

  const routeOptions: MultiSelectOption[] = useMemo(
    () => (routes.data ?? []).map((r) => ({ id: r.id, label: r.route_code, hint: r.name })),
    [routes.data],
  );

  const vehicleOptions: MultiSelectOption[] = useMemo(() => {
    const list: MultiSelectOption[] = (vehicles.data ?? [])
      .filter((v: any) => (v.status === "active" && !v.is_archived) || form.vehicle_ids.includes(v.id))
      .map((v: any) => ({
        id: v.id,
        label: v.vehicle_number,
        hint: v.status === "active" && !v.is_archived ? null : "inactive",
      }));
    const primary = editing?.vehicle_id;
    if (primary && !list.some((o) => o.id === primary) && editing?.vehicles?.vehicle_number) {
      list.unshift({ id: primary, label: editing.vehicles.vehicle_number, hint: "inactive" });
    }
    return list;
  }, [vehicles.data, form.vehicle_ids, editing]);

  const driverOptions: MultiSelectOption[] = useMemo(() => {
    const list: MultiSelectOption[] = (drivers.data ?? [])
      .filter((d: any) => !d.is_archived || form.driver_ids.includes(d.id))
      .map((d: any) => ({ id: d.id, label: d.full_name, hint: d.is_archived ? "archived" : null }));
    const primary = editing?.driver_id;
    if (primary && !list.some((o) => o.id === primary) && editing?.employees?.full_name) {
      list.unshift({ id: primary, label: editing.employees.full_name, hint: "archived" });
    }
    return list;
  }, [drivers.data, form.driver_ids, editing]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();
    if (!q) return trips.data ?? [];
    return (trips.data ?? []).filter((t: any) =>
      {
        const l = tripLabels(t);
        return [...l.routes, ...l.routeNames, ...l.vehicles, ...l.drivers, t.notes].some((f) =>
          (f ?? "").toLowerCase().includes(q),
        );
      },
    );
  }, [trips.data, search, tripLabels]);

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
  // Trips filled by QR scans have a total but no wet/dry split. Leaving wet/dry at 0 keeps that total.
  const scannedOnlyKg =
    editing &&
    Number(editing.wet_collected_kg ?? 0) + Number(editing.dry_collected_kg ?? 0) === 0 &&
    Number(editing.total_collected_kg ?? 0) > 0
      ? Number(editing.total_collected_kg)
      : 0;
  const savedTotalKg = totalKg === 0 && scannedOnlyKg > 0 ? scannedOnlyKg : totalKg;

  const openEdit = (trip: any) => {
    setEditing(trip);
    setUnit("kg");
    setForm({
      trip_date: trip.trip_date ?? "",
      route_ids: tripRouteIds(trip),
      vehicle_ids: tripVehicleIds(trip),
      driver_ids: tripDriverIds(trip),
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
      filtered.map((t: any) => {
        const l = tripLabels(t);
        return {
          date: t.trip_date,
          route: l.routes.join(", "),
          vehicle: l.vehicles.join(", "),
          driver: l.drivers.join(", "),
          status: t.status,
          wet_kg: t.wet_collected_kg ?? 0,
          dry_kg: t.dry_collected_kg ?? 0,
          total_kg: t.total_collected_kg ?? 0,
          started: t.started_at ?? "",
          ended: t.ended_at ?? "",
          notes: t.notes ?? "",
        };
      }),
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
                {filtered.map((t: any) => {
                  const l = tripLabels(t);
                  return (
                    <TableRow key={t.id}>
                      <TableCell className="whitespace-nowrap font-medium">{formatDate(t.trip_date)}</TableCell>
                      <TableCell>
                        {l.routes.length ? (
                          <>
                            <span className="font-mono text-xs">{l.routes.join(", ")}</span>
                            <span className="block text-xs text-muted-foreground">
                              {l.routes.length === 1 ? l.routeNames[0] : `${l.routes.length} routes`}
                            </span>
                          </>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell>{l.vehicles.length ? l.vehicles.join(", ") : "—"}</TableCell>
                      <TableCell>{l.drivers.length ? l.drivers.join(", ") : "—"}</TableCell>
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
                        <TableCell className="whitespace-nowrap text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Edit trip"
                            onClick={() => openEdit(t)}
                          >
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label="Delete trip"
                            className="text-destructive hover:text-destructive"
                            onClick={() => setDeleting(t)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  );
                })}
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
                {(editing && tripLabels(editing).routes.join(", ")) || "this trip"}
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
                    route_id: form.route_ids[0] ?? null,
                    route_ids: form.route_ids,
                    vehicle_id: form.vehicle_ids[0] ?? null,
                    vehicle_ids: form.vehicle_ids,
                    driver_id: form.driver_ids[0] ?? null,
                    driver_ids: form.driver_ids,
                    status: form.status,
                    started_at: fromDatetimeLocal(form.started_at),
                    ended_at: fromDatetimeLocal(form.ended_at),
                    wet_collected_kg: wetKg,
                    dry_collected_kg: dryKg,
                    total_collected_kg: savedTotalKg,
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
                <Label>Routes</Label>
                <MultiSelect
                  options={routeOptions}
                  value={form.route_ids}
                  onChange={(ids) => setForm((f) => ({ ...f, route_ids: ids }))}
                  placeholder="No route"
                  prompt="Select one or more routes"
                  emptyText="No routes yet."
                />
              </div>
              <div className="space-y-1.5">
                <Label>Vehicles</Label>
                <MultiSelect
                  options={vehicleOptions}
                  value={form.vehicle_ids}
                  onChange={(ids) => setForm((f) => ({ ...f, vehicle_ids: ids }))}
                  placeholder="No vehicle"
                  prompt="Select one or more vehicles"
                  emptyText="No active vehicles."
                />
              </div>
              <div className="space-y-1.5">
                <Label>Drivers</Label>
                <MultiSelect
                  options={driverOptions}
                  value={form.driver_ids}
                  onChange={(ids) => setForm((f) => ({ ...f, driver_ids: ids }))}
                  placeholder="No driver"
                  prompt="Select one or more drivers"
                  emptyText="No drivers yet."
                />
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
              <span className="font-semibold">{kgAndTonnes(savedTotalKg)}</span>
              {totalKg === 0 && scannedOnlyKg > 0 ? (
                <span className="block text-xs text-muted-foreground">
                  From QR scans. Enter wet and dry above to replace it.
                </span>
              ) : null}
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

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(v) => !v && setDeleting(null)}
        title={`Delete trip on ${deleting ? formatDate(deleting.trip_date) : ""}?`}
        description="This removes the trip permanently. Its scan records and waybills are kept but no longer linked to a trip."
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </div>
  );
}
