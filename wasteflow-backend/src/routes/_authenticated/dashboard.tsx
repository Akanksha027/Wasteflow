import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  Building2,
  CheckCircle2,
  AlertTriangle,
  Truck,
  Fuel,
  Recycle,
  Gauge,
  MapPin,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader, LoadingRows, EmptyState } from "@/components/common/PageHeader";
import { KpiCard } from "@/components/common/KpiCard";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { kg, tonnes, pct, todayISO, daysAgoISO, formatDateTime, coords, currency } from "@/lib/format";
import { formatDistance } from "@/lib/geofence";
import { generateDailyBoard } from "@/lib/ops";
import { qk } from "@/lib/api";
import { tripRouteIds, tripVehicleIds } from "@/lib/trips";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Operations Dashboard — AR ECOSYS" },
      { name: "description", content: "Live waste collection KPIs, route compliance and fleet activity." },
      { property: "og:title", content: "Operations Dashboard — AR ECOSYS" },
      { property: "og:description", content: "Live waste collection KPIs, route compliance and fleet activity." },
    ],
  }),
  component: DashboardPage,
});

function DashboardPage() {
  const [from, setFrom] = useState(daysAgoISO(6));
  const [to, setTo] = useState(todayISO());
  const [routeId, setRouteId] = useState<string>("all");

  const routes = useQuery({
    queryKey: qk.routes,
    queryFn: async () => {
      const { data, error } = await supabase.from("routes").select("*").order("route_code");
      if (error) throw error;
      return data;
    },
  });

  const dash = useQuery({
    queryKey: ["dashboard", from, to, routeId],
    queryFn: async () => {
      try {
        await generateDailyBoard(todayISO());
      } catch {
        // Board generation is best-effort; dashboard data still loads.
      }
      const eventQuery = supabase
        .from("collection_events")
        .select(
          "*, bwgs(name, bwg_code, qr_code, ward), routes(route_code, name), vehicles(vehicle_number), employees!collection_events_operator_id_fkey(full_name, employee_code)",
        )
        .gte("event_date", from)
        .lte("event_date", to)
        .order("scanned_at", { ascending: false });
      if (routeId !== "all") eventQuery.eq("route_id", routeId);

      const statusQuery = supabase.from("daily_bwg_status").select("*").eq("status_date", todayISO());
      if (routeId !== "all") statusQuery.eq("route_id", routeId);

      // Route filter for trips is applied below, so multi-route trips match on any of their routes.
      const tripQuery = supabase.from("collection_trips").select("*").gte("trip_date", from).lte("trip_date", to);

      const [events, statuses, trips, items, diesel, vehicles] = await Promise.all([
        eventQuery,
        statusQuery,
        tripQuery,
        supabase
          .from("collection_items")
          .select("quantity_kg, waste_types(code, name, color), collection_events!inner(event_date, route_id, trip_id)")
          .gte("collection_events.event_date", from)
          .lte("collection_events.event_date", to),
        supabase.from("diesel_logs").select("*").gte("log_date", from).lte("log_date", to),
        supabase.from("vehicles").select("*"),
      ]);

      for (const r of [events, statuses, trips, items, diesel, vehicles]) {
        if (r.error) throw r.error;
      }
      const allItems = (items.data ?? []) as any[];
      return {
        events: events.data ?? [],
        statuses: statuses.data ?? [],
        trips: (trips.data ?? []).filter((t) => routeId === "all" || tripRouteIds(t).includes(routeId)),
        items:
          routeId === "all" ? allItems : allItems.filter((it) => it.collection_events?.route_id === routeId),
        diesel: diesel.data ?? [],
        vehicles: vehicles.data ?? [],
      };
    },
  });

  const kpis = useMemo(() => {
    const d = dash.data;
    if (!d) return null;
    const scheduled = d.statuses.length;
    const collected = d.statuses.filter((s) => s.status === "collected" || s.status === "partially_collected").length;
    const missed = d.statuses.filter((s) => s.status === "missed").length;
    // Waste totals: a trip's own figure is the source of truth, so trips completed with wet/dry
    // typed in Trips History count even without QR scans. Scans linked to a counted trip are
    // already inside that trip's figure; scans with no (counted) trip are added on their own.
    const liveTrips = d.trips.filter((t) => t.status !== "cancelled");
    const liveTripIds = new Set(liveTrips.map((t) => t.id));
    const scannedKgByTrip = new Map<string, number>();
    for (const e of d.events) {
      if (e.trip_id) scannedKgByTrip.set(e.trip_id, (scannedKgByTrip.get(e.trip_id) ?? 0) + Number(e.total_kg ?? 0));
    }
    const typedKg = (t: any) => Number(t.wet_collected_kg ?? 0) + Number(t.dry_collected_kg ?? 0);
    const tripKg = (t: any) =>
      typedKg(t) > 0 ? typedKg(t) : Math.max(Number(t.total_collected_kg ?? 0), scannedKgByTrip.get(t.id) ?? 0);
    const looseEvents = d.events.filter((e) => !e.trip_id || !liveTripIds.has(e.trip_id));

    const totalKg =
      liveTrips.reduce((a, t) => a + tripKg(t), 0) + looseEvents.reduce((a, e) => a + Number(e.total_kg ?? 0), 0);

    const byType = new Map<string, { name: string; value: number; color: string }>();
    const addType = (code: string, name: string, color: string, value: number) => {
      if (!(value > 0)) return;
      const prev = byType.get(code) ?? { name, value: 0, color };
      prev.value += value;
      byType.set(code, prev);
    };
    // Trips with typed wet/dry replace their scanned item breakdown.
    const typedTripIds = new Set(liveTrips.filter((t) => typedKg(t) > 0).map((t) => t.id));
    for (const it of d.items) {
      const wt = it.waste_types;
      if (!wt) continue;
      if (it.collection_events?.trip_id && typedTripIds.has(it.collection_events.trip_id)) continue;
      addType(wt.code, wt.name, wt.color ?? "#16a34a", Number(it.quantity_kg ?? 0));
    }
    for (const t of liveTrips) {
      if (!typedTripIds.has(t.id)) continue;
      addType("WET", "Wet / Biodegradable", "#16a34a", Number(t.wet_collected_kg ?? 0));
      addType("DRY", "Dry / Recyclable", "#f59e0b", Number(t.dry_collected_kg ?? 0));
    }

    const activeVehicles = d.vehicles.filter((v) => v.status === "active").length;
    const inProgress = d.trips.filter((t) => t.status === "in_progress").length;
    const completedTrips = d.trips.filter((t) => t.status === "completed").length;
    const litres = d.diesel.reduce((a, l) => a + Number(l.litres ?? 0), 0);
    const fuelCost = d.diesel.reduce((a, l) => a + Number(l.total_amount ?? 0), 0);

    const trendMap = new Map<string, number>();
    const addTrend = (date: string, value: number) => trendMap.set(date, (trendMap.get(date) ?? 0) + value);
    for (const t of liveTrips) addTrend(t.trip_date, tripKg(t));
    for (const e of looseEvents) addTrend(e.event_date, Number(e.total_kg ?? 0));
    const trend = [...trendMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, value]) => ({ date: date.slice(5), kg: Math.round(value) }));

    const routePerf = (routes.data ?? []).map((r) => {
      // A trip covering several routes has its kg split evenly across them.
      const fromTrips = liveTrips.reduce((a, t) => {
        const ids = tripRouteIds(t);
        return ids.includes(r.id) ? a + tripKg(t) / ids.length : a;
      }, 0);
      const fromLoose = looseEvents
        .filter((e) => e.route_id === r.id)
        .reduce((a, e) => a + Number(e.total_kg ?? 0), 0);
      return {
        route: r.route_code,
        kg: Math.round(fromTrips + fromLoose),
        stops: d.events.filter((e) => e.route_id === r.id).length,
      };
    });

    const vehicleUtil = d.vehicles.map((v) => ({
      vehicle: v.vehicle_number.slice(-4),
      trips: d.trips.filter((t) => tripVehicleIds(t).includes(v.id)).length,
    }));

    return {
      scheduled,
      collected,
      missed,
      compliance: pct(collected, scheduled),
      totalKg,
      composition: [...byType.values()],
      activeVehicles,
      inProgress,
      completedTrips,
      totalTrips: d.trips.length,
      litres,
      fuelCost,
      trend,
      routePerf,
      vehicleUtil,
      exceptions: d.events.filter((e) => e.status !== "collected" || e.latitude == null).slice(0, 8),
      recent: d.events.slice(0, 8),
    };
  }, [dash.data, routes.data]);

  return (
    <div>
      <PageHeader
        title="Operations Dashboard"
        description="Live collection performance across all routes. Today's board is generated automatically."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-[150px]" />
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-[150px]" />
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={routeId === "all" ? "default" : "outline"}
                onClick={() => setRouteId("all")}
              >
                All
              </Button>
              {(routes.data ?? []).map((r) => (
                <Button
                  key={r.id}
                  size="sm"
                  variant={routeId === r.id ? "default" : "outline"}
                  onClick={() => setRouteId(r.id)}
                >
                  {r.route_code}
                </Button>
              ))}
            </div>
          </div>
        }
      />

      {dash.isLoading || !kpis ? (
        <LoadingRows rows={6} />
      ) : (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="BWGs scheduled today" value={kpis.scheduled} icon={Building2} tone="primary" />
            <KpiCard
              label="Collected today"
              value={kpis.collected}
              sub={`${kpis.compliance}% compliance`}
              icon={CheckCircle2}
            />
            <KpiCard label="Missed today" value={kpis.missed} icon={AlertTriangle} tone="danger" />
            <KpiCard
              label="Waste collected"
              value={tonnes(kpis.totalKg)}
              sub={kg(kpis.totalKg)}
              icon={Recycle}
              tone="accent"
            />
            <KpiCard label="Active vehicles" value={kpis.activeVehicles} icon={Truck} />
            <KpiCard
              label="Trips completed"
              value={kpis.completedTrips}
              sub={`${kpis.inProgress} in progress · ${kpis.totalTrips} in range`}
              icon={Gauge}
            />
            <KpiCard
              label="Diesel consumed"
              value={`${kpis.litres.toFixed(1)} L`}
              sub={currency(kpis.fuelCost)}
              icon={Fuel}
            />
            <KpiCard
              label="Route completion"
              value={`${kpis.compliance}%`}
              sub={`${kpis.collected}/${kpis.scheduled} stops`}
              icon={MapPin}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader>
                <CardTitle className="text-base">Daily waste trend</CardTitle>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={kpis.trend}>
                    <defs>
                      <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--color-primary)" stopOpacity={0.45} />
                        <stop offset="100%" stopColor="var(--color-primary)" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                    <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip formatter={(v: number) => kg(v)} />
                    <Area dataKey="kg" stroke="var(--color-primary)" fill="url(#g1)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Waste composition</CardTitle>
              </CardHeader>
              <CardContent className="h-64">
                {kpis.composition.length === 0 ? (
                  <EmptyState title="No quantities recorded" />
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={kpis.composition} dataKey="value" nameKey="name" innerRadius={45} outerRadius={80}>
                        {kpis.composition.map((c) => (
                          <Cell key={c.name} fill={c.color} />
                        ))}
                      </Pie>
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Tooltip formatter={(v: number) => kg(v)} />
                    </PieChart>
                  </ResponsiveContainer>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Route performance</CardTitle>
              </CardHeader>
              <CardContent className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={kpis.routePerf}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                    <XAxis dataKey="route" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip formatter={(v: number) => kg(v)} />
                    <Bar dataKey="kg" fill="var(--color-primary)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Vehicle utilization (trips)</CardTitle>
              </CardHeader>
              <CardContent className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={kpis.vehicleUtil}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
                    <XAxis dataKey="vehicle" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
                    <Tooltip />
                    <Bar dataKey="trips" fill="var(--color-accent)" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Exceptions</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {kpis.exceptions.length === 0 ? (
                  <EmptyState title="No exceptions" description="Every collection has GPS and full status." />
                ) : (
                  kpis.exceptions.map((e: any) => (
                    <div key={e.id} className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm">
                      <span className="truncate">{e.bwgs?.name ?? "Unknown"}</span>
                      <StatusBadge status={e.latitude == null ? "missed" : e.status} />
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle className="text-base">Recent scans & collections</CardTitle>
              <Link to="/trips-history" className="text-sm text-primary underline-offset-4 hover:underline">
                View all
              </Link>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Generator / area</TableHead>
                    <TableHead>QR</TableHead>
                    <TableHead>Route</TableHead>
                    <TableHead>Driver</TableHead>
                    <TableHead>Scanned</TableHead>
                    <TableHead>GPS</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead>Photo</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {kpis.recent.map((e: any) => (
                    <TableRow key={e.id}>
                      <TableCell>
                        <p className="font-medium">{e.bwgs?.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {[e.bwgs?.bwg_code, e.bwgs?.ward].filter(Boolean).join(" · ") || "—"}
                        </p>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{e.bwgs?.qr_code ?? "—"}</TableCell>
                      <TableCell>{e.routes?.route_code}</TableCell>
                      <TableCell>{e.employees?.full_name ?? "—"}</TableCell>
                      <TableCell className="whitespace-nowrap">{formatDateTime(e.scanned_at)}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {coords(e.latitude, e.longitude)}
                        {e.checklist?.geofence?.status === "outside" ? (
                          <span className="mt-1 block w-fit rounded-full border border-warning/50 bg-warning/15 px-2 py-0.5 font-medium text-foreground">
                            {formatDistance(e.checklist.geofence.distance_m)} from pin
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{kg(e.total_kg)}</TableCell>
                      <TableCell className="max-w-[180px] text-xs text-muted-foreground">
                        {e.remarks ? <span className="line-clamp-2 text-foreground">{e.remarks}</span> : "—"}
                      </TableCell>
                      <TableCell>
                        {e.photo_url ? (
                          <a
                            href={e.photo_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-block overflow-hidden rounded border"
                            title="Open collection photo"
                          >
                            <img src={e.photo_url} alt="Collection evidence" className="size-12 object-cover" />
                          </a>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={e.status} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
