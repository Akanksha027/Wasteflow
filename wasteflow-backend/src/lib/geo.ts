export type GeoFix = {
  latitude: number | null;
  longitude: number | null;
  accuracy_m: number | null;
  capturedAt: string;
  error?: string;
};

/** A reading within this many metres is good enough to stop waiting for a better one. */
const GOOD_ENOUGH_M = 20;

/**
 * Current position from the browser. Listens for up to `timeoutMs`, keeps the most precise
 * reading, and returns early once one is within GOOD_ENOUGH_M. The first reading is often a
 * coarse Wi-Fi / IP estimate hundreds of metres off, so it is not taken as-is, and cached
 * positions are not accepted.
 */
export async function captureGeo(timeoutMs = 10000): Promise<GeoFix> {
  const capturedAt = new Date().toISOString();
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    return { latitude: null, longitude: null, accuracy_m: null, capturedAt, error: "Geolocation unavailable" };
  }
  return new Promise<GeoFix>((resolve) => {
    let best: GeolocationPosition | null = null;
    let lastError: string | undefined;
    let done = false;

    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      navigator.geolocation.clearWatch(watchId);
      if (best) {
        resolve({
          latitude: Number(best.coords.latitude.toFixed(6)),
          longitude: Number(best.coords.longitude.toFixed(6)),
          accuracy_m: Number.isFinite(best.coords.accuracy) ? Number(best.coords.accuracy.toFixed(1)) : null,
          capturedAt: new Date(best.timestamp || Date.now()).toISOString(),
        });
      } else {
        resolve({
          latitude: null,
          longitude: null,
          accuracy_m: null,
          capturedAt,
          error: lastError || "Could not get a location fix",
        });
      }
    };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (!best || pos.coords.accuracy <= best.coords.accuracy) best = pos;
        if (pos.coords.accuracy <= GOOD_ENOUGH_M) finish();
      },
      (err) => {
        lastError = err.message || "Location permission denied";
        // Permission denied will not recover by waiting.
        if (err.code === err.PERMISSION_DENIED) finish();
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
    const timer = setTimeout(finish, timeoutMs);
  });
}
