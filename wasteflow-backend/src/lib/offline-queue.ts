import { supabase } from "@/integrations/supabase/client";
import { tripHasFilter } from "@/lib/trips";

export type QueuedCollection = {
  localId: string;
  createdAt: string;
  payload: {
    /** `id` is chosen on the device, so a retry finishes the same record instead of adding another. */
    event: Record<string, unknown>;
    /** Login that made the scan. Used to find the driver and trip when the scan had no connection. */
    user_id?: string | null;
    items: { id?: string; waste_type_id: string; quantity: number; unit: string; quantity_kg: number }[];
    status: { status_date: string; bwg_id: string; route_id: string | null; status: string; collected_kg: number };
  };
};

const KEY = "wasteflow:pending-collections";

export function readQueue(): QueuedCollection[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(window.localStorage.getItem(KEY) ?? "[]") as QueuedCollection[];
  } catch {
    return [];
  }
}

function writeQueue(items: QueuedCollection[]) {
  window.localStorage.setItem(KEY, JSON.stringify(items));
  window.dispatchEvent(new CustomEvent("wasteflow:queue-changed"));
}

export function enqueue(item: QueuedCollection) {
  writeQueue([...readQueue(), item]);
}

export function removeFromQueue(localId: string) {
  writeQueue(readQueue().filter((q) => q.localId !== localId));
}

/** Collections saved by older versions have no ids yet. */
function withIds(item: QueuedCollection): QueuedCollection {
  const { event, items } = item.payload;
  if (event["id"] && items.every((i) => i.id)) return item;
  return {
    ...item,
    payload: {
      ...item.payload,
      event: { ...event, id: event["id"] ?? item.localId },
      items: items.map((i) => ({ ...i, id: i.id ?? crypto.randomUUID() })),
    },
  };
}

/** Driver, trip and vehicle for a login on a day. Throws if they could not be looked up. */
async function findOperator(userId: string, date: string) {
  const { data: emp, error } = await supabase
    .from("employees")
    .select("id, assigned_vehicle_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!emp) return {};

  const findTrip = (byAnyDriver: boolean, openOnly: boolean) => {
    let q = supabase.from("collection_trips").select("id, vehicle_id").eq("trip_date", date);
    q = byAnyDriver ? q.or(tripHasFilter("driver", emp.id)) : q.eq("driver_id", emp.id);
    q = openOnly ? q.in("status", ["in_progress", "not_started"]) : q.neq("status", "cancelled");
    return q.order("created_at", { ascending: false }).limit(1).maybeSingle();
  };
  // Before the driver_ids migration is applied, fall back to the single driver column.
  const lookup = async (openOnly: boolean) => {
    let res = await findTrip(true, openOnly);
    if (res.error) res = await findTrip(false, openOnly);
    if (res.error) throw res.error;
    return res.data;
  };
  // A queued scan can reach us after its trip was closed.
  const trip = (await lookup(true)) ?? (await lookup(false));
  return {
    operator_id: emp.id,
    trip_id: trip?.id ?? null,
    vehicle_id: trip?.vehicle_id ?? emp.assigned_vehicle_id ?? null,
  };
}

/** Safe to call again with the same payload after a failure part-way through. */
export async function submitCollection(payload: QueuedCollection["payload"]): Promise<{ id: string }> {
  const eventId = String(payload.event["id"]);
  const event = { ...payload.event };
  if (!event["operator_id"] && payload.user_id) {
    Object.assign(event, await findOperator(payload.user_id, String(event["event_date"])));
  }

  const once = { onConflict: "id", ignoreDuplicates: true };
  const { error } = await supabase.from("collection_events").upsert(event as never, once);
  if (error) throw error;

  if (payload.items.length > 0) {
    const { error: itemErr } = await supabase
      .from("collection_items")
      .upsert(payload.items.map((i) => ({ ...i, event_id: eventId })) as never, once);
    if (itemErr) throw itemErr;
  }

  const { error: statusErr } = await supabase.from("daily_bwg_status").upsert(
    {
      ...payload.status,
      event_id: eventId,
    } as never,
    { onConflict: "status_date,bwg_id" },
  );
  if (statusErr) throw statusErr;

  const tripId = event["trip_id"] as string | null | undefined;
  if (tripId) {
    const { data: events, error: sumErr } = await supabase
      .from("collection_events")
      .select("total_kg")
      .eq("trip_id", tripId);
    if (sumErr) throw sumErr;
    const total = events.reduce((sum, e) => sum + Number(e.total_kg ?? 0), 0);
    const { error: tripErr } = await supabase
      .from("collection_trips")
      .update({ total_collected_kg: total } as never)
      .eq("id", tripId);
    if (tripErr) throw tripErr;
  }

  const { error: gpsErr } = await supabase.from("gps_events").upsert(
    {
      id: eventId,
      event_type: "collection_completed",
      bwg_id: event["bwg_id"],
      trip_id: tripId ?? null,
      vehicle_id: event["vehicle_id"] ?? null,
      employee_id: event["operator_id"] ?? null,
      latitude: event["latitude"] ?? null,
      longitude: event["longitude"] ?? null,
      accuracy_m: event["accuracy_m"] ?? null,
      recorded_at: event["scanned_at"],
    } as never,
    once,
  );
  if (gpsErr) throw gpsErr;

  return { id: eventId };
}

/** The stop already has another collection for that day (idx_events_unique_day). */
export const isAlreadyCollected = (err: unknown) => (err as { code?: string } | null)?.code === "23505";

export type FlushResult = { synced: number; failed: number; reason: string | null };

let running: Promise<FlushResult> | null = null;

/** Sends everything waiting on this device. Calls made while one is running share its result. */
export function flushQueue(): Promise<FlushResult> {
  running ??= sendQueue().finally(() => {
    running = null;
  });
  return running;
}

async function sendQueue(): Promise<FlushResult> {
  const queue = readQueue().map(withIds);
  if (queue.length === 0) return { synced: 0, failed: 0, reason: null };
  // Keep the ids before sending, so a retry after a page reload reuses them.
  writeQueue(queue);
  let synced = 0;
  let failed = 0;
  let reason: string | null = null;
  for (const item of queue) {
    try {
      await submitCollection(item.payload);
      removeFromQueue(item.localId);
      synced += 1;
    } catch (err) {
      console.warn("Collection not synced yet:", err);
      failed += 1;
      reason ??= isAlreadyCollected(err)
        ? "that stop already has a collection for the day"
        : ((err as { message?: string } | null)?.message ?? "unknown error");
    }
  }
  return { synced, failed, reason };
}

/** navigator.onLine can be wrong (VPNs, sleep), so an "offline" is checked with a real request. */
export async function isOnline(): Promise<boolean> {
  if (navigator.onLine) return true;
  try {
    await fetch("/favicon.ico", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

export function clearQueue() {
  writeQueue([]);
}
