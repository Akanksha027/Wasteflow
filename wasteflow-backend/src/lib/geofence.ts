/** Scans further than this from the dustbin's map pin are flagged, not blocked. */
export const GEOFENCE_M = 200;
/** GPS error allowed for, so a weak fix near the bin is not flagged. */
const MAX_ACCURACY_ALLOWANCE_M = 100;

type Point = { latitude?: number | null; longitude?: number | null; accuracy_m?: number | null };

export type GeofenceCheck = {
  status: "inside" | "outside" | "no_pin" | "no_gps";
  distance_m: number | null;
  limit_m: number;
};

export function checkGeofence(pin: Point, scan: Point | null): GeofenceCheck {
  const result = (status: GeofenceCheck["status"], distance_m: number | null = null) => ({
    status,
    distance_m,
    limit_m: GEOFENCE_M,
  });
  if (pin.latitude == null || pin.longitude == null) return result("no_pin");
  if (scan?.latitude == null || scan.longitude == null) return result("no_gps");

  const rad = Math.PI / 180;
  const lat1 = Number(pin.latitude) * rad;
  const lat2 = Number(scan.latitude) * rad;
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(((Number(scan.longitude) - Number(pin.longitude)) * rad) / 2) ** 2;
  const metres = Math.round(2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h))));
  const allowance = Math.min(Number(scan.accuracy_m ?? 0), MAX_ACCURACY_ALLOWANCE_M);
  return result(metres - allowance > GEOFENCE_M ? "outside" : "inside", metres);
}

export const formatDistance = (m: number | null) =>
  m == null ? "—" : m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`;

/** Note saved with the collection, so supervisors see it in the dashboard's Notes column. */
export const geofenceNote = (check: GeofenceCheck, reason: string) =>
  `Scanned ${formatDistance(check.distance_m)} from the pin: ${reason.trim()}`;
