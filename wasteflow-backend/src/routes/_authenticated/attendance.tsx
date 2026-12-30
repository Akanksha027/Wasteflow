import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCheck, ChevronLeft, ChevronRight, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { EmptyState, LoadingRows, PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ROLE_LABELS, useAuth, type AppRole } from "@/hooks/useAuth";
import { downloadCsv } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/attendance")({
  head: () => ({
    meta: [
      { title: "Staff Attendance — AR ECOSYS" },
      { name: "description", content: "Daily attendance and monthly totals for supervisors, drivers and field workers." },
    ],
  }),
  component: AttendancePage,
});

type Status = "present" | "absent";
type Staff = {
  id: string;
  employee_code: string;
  full_name: string;
  role: AppRole;
  status: string;
  is_archived: boolean;
};
type Mark = { employee_id: string; attendance_date: string; status: Status };

const ROLES: AppRole[] = ["supervisor", "driver", "field_worker"];
const PAGE = 1000;

/** Today in India. Shifts start before 05:30, when the UTC date is still yesterday. */
const indiaToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const shift = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const longDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
const daysIn = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
};

const table = () => supabase.from("staff_attendance" as never) as any;
const missingTable = (err: unknown) =>
  ["PGRST205", "42P01"].includes((err as { code?: string } | null)?.code ?? "");

async function loadMarks(from: string, to: string): Promise<Mark[]> {
  const all: Mark[] = [];
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await table()
      .select("employee_id, attendance_date, status")
      .gte("attendance_date", from)
      .lte("attendance_date", to)
      .order("attendance_date")
      .order("employee_id")
      .range(start, start + PAGE - 1);
    if (error) throw error;
    all.push(...(data as Mark[]));
    if (data.length < PAGE) return all;
  }
}

function useStaff(enabled: boolean) {
  return useQuery({
    queryKey: ["employees", "attendance"],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employees")
        .select("id, employee_code, full_name, role, status, is_archived")
        .in("role", ROLES as never)
        .order("full_name");
      if (error) throw error;
      return data as Staff[];
    },
  });
}

const isCurrent = (s: Staff) => !s.is_archived && s.status === "active";

function AttendancePage() {
  const { isManager, loading } = useAuth();
  const staff = useStaff(isManager);

  if (loading) return <LoadingRows />;
  if (!isManager) {
    return <p className="text-sm text-muted-foreground">Only admins and supervisors can see staff attendance.</p>;
  }
  return (
    <div>
      <PageHeader title="Staff Attendance" description="Mark who is present each day and see monthly totals." />
      <Tabs defaultValue="daily">
        <TabsList className="mb-3">
          <TabsTrigger value="daily">Daily</TabsTrigger>
          <TabsTrigger value="monthly">Monthly</TabsTrigger>
        </TabsList>
        <TabsContent value="daily">
          <Daily staff={staff.data} error={staff.error} />
        </TabsContent>
        <TabsContent value="monthly">
          <Monthly staff={staff.data} error={staff.error} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function LoadError({ error }: { error: unknown }) {
  return (
    <Card>
      <CardContent className="p-6">
        <EmptyState
          title={missingTable(error) ? "Attendance is not switched on yet" : "Could not load attendance"}
          description={
            missingTable(error)
              ? "The database needs a one-time update: run 20261230120000_staff_attendance.sql in the Supabase SQL editor, then refresh this page."
              : ((error as { message?: string } | null)?.message ?? "Refresh the page and try again.")
          }
        />
      </CardContent>
    </Card>
  );
}

function Daily({ staff, error }: { staff: Staff[] | undefined; error: unknown }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const today = indiaToday();
  const [date, setDate] = useState(today);
  const [search, setSearch] = useState("");
  const key = ["attendance", "day", date];
  const marks = useQuery({ queryKey: key, queryFn: () => loadMarks(date, date), retry: 1 });

  const byId = useMemo(() => new Map((marks.data ?? []).map((m) => [m.employee_id, m.status])), [marks.data]);
  const people = useMemo(() => (staff ?? []).filter((s) => isCurrent(s) || byId.has(s.id)), [staff, byId]);
  const shown = people.filter((s) => `${s.full_name} ${s.employee_code}`.toLowerCase().includes(search.toLowerCase()));
  const unmarked = people.filter((s) => !byId.has(s.id));
  const count = (status: Status) => people.filter((s) => byId.get(s.id) === status).length;

  const save = useMutation({
    mutationFn: async ({ ids, status, day }: { ids: string[]; status: Status | null; day: string }) => {
      const { error: err } = status
        ? await table().upsert(
            ids.map((employee_id) => ({ employee_id, attendance_date: day, status, marked_by: user?.id ?? null })),
            { onConflict: "employee_id,attendance_date" },
          )
        : await table().delete().in("employee_id", ids).eq("attendance_date", day);
      if (err) throw err;
    },
    // Show the tap at once; the refetch below corrects it if saving failed.
    onMutate: async ({ ids, status, day }) => {
      const dayKey = ["attendance", "day", day];
      await qc.cancelQueries({ queryKey: dayKey });
      qc.setQueryData<Mark[]>(dayKey, (old = []) => [
        ...old.filter((m) => !ids.includes(m.employee_id)),
        ...(status ? ids.map((employee_id) => ({ employee_id, attendance_date: day, status })) : []),
      ]);
    },
    onError: (e: any) => toast.error(`Attendance not saved: ${e?.message ?? "try again"}`),
    onSettled: () => {
      if (qc.isMutating({ mutationKey: ["attendance-save"] }) <= 1) void qc.invalidateQueries({ queryKey: ["attendance"] });
    },
    mutationKey: ["attendance-save"],
  });

  if (error || marks.error) return <LoadError error={error ?? marks.error} />;

  return (
    <Card>
      <CardContent className="space-y-4 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => setDate(shift(date, -1))}>
              <ChevronLeft className="size-4" />
            </Button>
            <Input
              type="date"
              aria-label="Attendance date"
              className="w-[160px]"
              value={date}
              max={today}
              onChange={(e) => e.target.value && e.target.value <= today && setDate(e.target.value)}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label="Next day"
              disabled={date >= today}
              onClick={() => setDate(shift(date, 1))}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>
          <Input
            placeholder="Search staff…"
            className="max-w-[220px]"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Button
            className="sm:ml-auto"
            variant="outline"
            disabled={unmarked.length === 0 || !marks.data}
            onClick={() => save.mutate({ ids: unmarked.map((s) => s.id), status: "present", day: date })}
          >
            <CheckCheck className="size-4" /> Mark remaining present ({unmarked.length})
          </Button>
        </div>

        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
          <p className="font-semibold">{longDate(date)}</p>
          <p className="text-success">{count("present")} present</p>
          <p className="text-destructive">{count("absent")} absent</p>
          <p className="text-muted-foreground">{unmarked.length} not marked</p>
        </div>

        {!staff || marks.isLoading ? (
          <LoadingRows />
        ) : people.length === 0 ? (
          <EmptyState title="No staff yet" description="Add supervisors, drivers and field workers under Staff & Drivers." />
        ) : shown.length === 0 ? (
          <EmptyState title="No match" description="No staff match this search." />
        ) : (
          ROLES.map((role) => {
            const group = shown.filter((s) => s.role === role);
            if (group.length === 0) return null;
            return (
              <section key={role}>
                <h2 className="mb-1 text-sm font-semibold text-muted-foreground">
                  {ROLE_LABELS[role]}s ({group.length})
                </h2>
                <ul className="divide-y rounded-md border">
                  {group.map((s) => {
                    const current = byId.get(s.id);
                    const button = (status: Status) => (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-pressed={current === status}
                        aria-label={`${s.full_name}: ${status}`}
                        title={current === status ? "Press again to clear" : undefined}
                        className={cn(
                          "min-w-[92px]",
                          current === status &&
                            (status === "present"
                              ? "border-success bg-success text-white hover:bg-success/90 hover:text-white"
                              : "border-destructive bg-destructive text-white hover:bg-destructive/90 hover:text-white"),
                        )}
                        onClick={() =>
                          save.mutate({ ids: [s.id], status: current === status ? null : status, day: date })
                        }
                      >
                        {status === "present" ? <Check className="size-4" /> : <X className="size-4" />}
                        {status === "present" ? "Present" : "Absent"}
                      </Button>
                    );
                    return (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{s.full_name}</p>
                          <p className="text-xs text-muted-foreground">{s.employee_code}</p>
                        </div>
                        <div className="flex gap-2">
                          {button("present")}
                          {button("absent")}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

function Monthly({ staff, error }: { staff: Staff[] | undefined; error: unknown }) {
  const today = indiaToday();
  const [month, setMonth] = useState(today.slice(0, 7));
  const total = daysIn(month);
  const marks = useQuery({
    queryKey: ["attendance", "month", month],
    queryFn: () => loadMarks(`${month}-01`, `${month}-${String(total).padStart(2, "0")}`),
    retry: 1,
  });

  const days = Array.from({ length: total }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
  const passed = days.filter((d) => d <= today).length;
  const rows = useMemo(() => {
    const byPerson = new Map<string, Map<string, Status>>();
    for (const m of marks.data ?? []) {
      if (!byPerson.has(m.employee_id)) byPerson.set(m.employee_id, new Map());
      byPerson.get(m.employee_id)!.set(m.attendance_date, m.status);
    }
    return (staff ?? [])
      .filter((s) => isCurrent(s) || byPerson.has(s.id))
      .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.full_name.localeCompare(b.full_name))
      .map((s) => {
        const marked = byPerson.get(s.id) ?? new Map<string, Status>();
        const present = [...marked.values()].filter((v) => v === "present").length;
        return { staff: s, marked, present, absent: marked.size - present };
      });
  }, [staff, marks.data]);

  if (error || marks.error) return <LoadError error={error ?? marks.error} />;

  return (
    <Card>
      <CardContent className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="month"
            aria-label="Month"
            className="w-[180px]"
            value={month}
            max={today.slice(0, 7)}
            onChange={(e) => /^\d{4}-\d{2}$/.test(e.target.value) && setMonth(e.target.value)}
          />
          <Button
            className="sm:ml-auto"
            variant="outline"
            disabled={rows.length === 0 || !marks.data}
            onClick={() =>
              downloadCsv(
                `attendance-${month}.csv`,
                rows.map((r) => ({
                  "Employee ID": r.staff.employee_code,
                  Name: r.staff.full_name,
                  Role: ROLE_LABELS[r.staff.role],
                  Present: r.present,
                  Absent: r.absent,
                  "Not marked": Math.max(0, passed - r.marked.size),
                  ...Object.fromEntries(
                    days.map((d) => [d, r.marked.get(d) === "present" ? "P" : r.marked.get(d) === "absent" ? "A" : ""]),
                  ),
                })),
              )
            }
          >
            Export CSV
          </Button>
        </div>

        {!staff || marks.isLoading ? (
          <LoadingRows />
        ) : rows.length === 0 ? (
          <EmptyState title="No staff yet" description="Add supervisors, drivers and field workers under Staff & Drivers." />
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th scope="col" className="sticky left-0 z-10 min-w-[150px] bg-card px-3 py-2 text-left">Staff</th>
                  <th scope="col" className="px-2 py-2 text-right">Present</th>
                  <th scope="col" className="px-2 py-2 text-right">Absent</th>
                  <th scope="col" className="whitespace-nowrap px-2 py-2 text-right">Not marked</th>
                  {days.map((d) => (
                    <th key={d} scope="col" className={cn("px-1 py-2 text-center", d === today && "text-foreground")}>
                      {Number(d.slice(8))}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.staff.id} className="border-b last:border-0">
                    <th scope="row" className="sticky left-0 z-10 bg-card px-3 py-2 text-left font-normal">
                      <p className="font-medium">{r.staff.full_name}</p>
                      <p className="text-xs text-muted-foreground">{ROLE_LABELS[r.staff.role]}</p>
                    </th>
                    <td className="px-2 text-right font-semibold tabular-nums text-success">{r.present}</td>
                    <td className="px-2 text-right font-semibold tabular-nums text-destructive">{r.absent}</td>
                    <td className="px-2 text-right tabular-nums text-muted-foreground">
                      {Math.max(0, passed - r.marked.size)}
                    </td>
                    {days.map((d) => {
                      const v = r.marked.get(d);
                      return (
                        <td key={d} className="px-1 py-2 text-center text-xs">
                          {v === "present" ? (
                            <span className="font-semibold text-success" title={`${d}: present`}>P</span>
                          ) : v === "absent" ? (
                            <span className="font-semibold text-destructive" title={`${d}: absent`}>A</span>
                          ) : (
                            <span className="text-muted-foreground/50">{d <= today ? "–" : ""}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
