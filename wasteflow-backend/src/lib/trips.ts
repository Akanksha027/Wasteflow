/**
 * A trip can cover several routes / vehicles / drivers (route_ids, vehicle_ids, driver_ids).
 * The single route_id / vehicle_id / driver_id column is always the first of each list.
 * Older rows (or a database without the list columns yet) only have the single column.
 */
function idList(list: unknown, primary: unknown): string[] {
  const ids = Array.isArray(list) ? (list.filter(Boolean) as string[]) : [];
  if (ids.length) return ids;
  return typeof primary === "string" && primary ? [primary] : [];
}

export const tripRouteIds = (t: any): string[] => idList(t?.route_ids, t?.route_id);
export const tripVehicleIds = (t: any): string[] => idList(t?.vehicle_ids, t?.vehicle_id);
export const tripDriverIds = (t: any): string[] => idList(t?.driver_ids, t?.driver_id);

/** PostgREST `or` filter matching trips whose single column or list contains `id`. */
export const tripHasFilter = (column: "route" | "vehicle" | "driver", id: string) =>
  `${column}_id.eq.${id},${column}_ids.cs.{${id}}`;
