import { Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import { LocationCoords } from '../types';

/** A reading within this many metres is good enough to stop waiting for a better one. */
const GOOD_ENOUGH_M = 20;
/** Positions older than this are not trusted as "where the driver is now". */
const MAX_FIX_AGE_MS = 60_000;
/** While watching, ignore a much worse reading if a better one arrived this recently. */
const KEEP_BETTER_FIX_MS = 30_000;
const COARSE_M = 50;

type TimedCoords = LocationCoords & { at: number };

let lastKnown: TimedCoords | null = null;

const acc = (c: { accuracy: number | null } | null) => c?.accuracy ?? Number.POSITIVE_INFINITY;

function toCoords(loc: Location.LocationObject): TimedCoords {
  return {
    latitude: loc.coords.latitude,
    longitude: loc.coords.longitude,
    accuracy: loc.coords.accuracy ?? null,
    at: loc.timestamp || Date.now(),
  };
}

function strip(c: TimedCoords): LocationCoords {
  return { latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy };
}

function remember(coords: TimedCoords): LocationCoords {
  lastKnown = coords;
  return strip(coords);
}

function isFresh(c: TimedCoords | null, maxAgeMs = MAX_FIX_AGE_MS): c is TimedCoords {
  return !!c && Date.now() - c.at <= maxAgeMs;
}

/** Last position seen in this app session, if it is recent enough to trust. */
export function getLastKnownLocation(): LocationCoords | null {
  return isFresh(lastKnown, 5 * 60_000) ? strip(lastKnown) : null;
}

export async function requestLocationPermission(): Promise<boolean> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  return status === 'granted';
}

/**
 * Current position from GPS. Listens for up to `timeoutMs`, keeps the most precise reading,
 * and returns early once one is within GOOD_ENOUGH_M. The phone's first reading is often a
 * coarse Wi-Fi / cell-tower estimate hundreds of metres off, so it is not taken as-is.
 * Falls back to a recent (< 1 min) cached position, else null.
 */
export async function getCurrentLocation(options?: { timeoutMs?: number }): Promise<LocationCoords | null> {
  const timeoutMs = options?.timeoutMs ?? 6000;
  try {
    const hasPermission = await requestLocationPermission();
    if (!hasPermission) return getLastKnownLocation();

    let best: TimedCoords | null = isFresh(lastKnown) ? lastKnown : null;
    if (best && acc(best) <= GOOD_ENOUGH_M && isFresh(best, 10_000)) return strip(best);

    let sub: Location.LocationSubscription | null = null;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      void Location.watchPositionAsync(
        { accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 },
        (loc) => {
          const c = toCoords(loc);
          if (!best || acc(c) <= acc(best) || !isFresh(best, 10_000)) best = c;
          if (acc(c) <= GOOD_ENOUGH_M) {
            clearTimeout(timer);
            resolve();
          }
        },
      )
        .then((s) => {
          sub = s;
        })
        .catch(() => {
          clearTimeout(timer);
          resolve();
        });
    });
    (sub as Location.LocationSubscription | null)?.remove();

    if (best) return remember(best);

    const cached = await Location.getLastKnownPositionAsync({ maxAge: MAX_FIX_AGE_MS }).catch(() => null);
    return cached ? remember(toCoords(cached)) : null;
  } catch (e) {
    console.warn('Location capture failed:', e);
    return getLastKnownLocation();
  }
}

export function formatAccuracy(accuracy: number | null): string {
  if (accuracy === null) return 'Unknown';
  return `±${Math.round(accuracy)}m`;
}

export async function watchCurrentLocation(
  onChange: (coords: LocationCoords) => void,
): Promise<{ remove: () => void } | null> {
  try {
    const hasPermission = await requestLocationPermission();
    if (!hasPermission) return null;

    const sub = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval: 3000,
        distanceInterval: 5,
      },
      (loc) => {
        const c = toCoords(loc);
        // Skip a coarse network estimate if a clearly better GPS reading arrived moments ago.
        if (
          acc(c) > COARSE_M &&
          lastKnown &&
          acc(lastKnown) < acc(c) &&
          Date.now() - lastKnown.at < KEEP_BETTER_FIX_MS
        ) {
          return;
        }
        onChange(remember(c));
      },
    );
    return sub;
  } catch (e) {
    console.warn('Location watch failed:', e);
    return null;
  }
}

export function openTurnByTurn(lat: number, lng: number, label?: string) {
  const encoded = encodeURIComponent(label || `${lat},${lng}`);
  const url = Platform.select({
    ios: `http://maps.apple.com/?daddr=${lat},${lng}&q=${encoded}`,
    default: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`,
  });
  void Linking.openURL(url!);
}

export function openRouteInMaps(
  stops: { latitude: number; longitude: number }[],
) {
  if (stops.length === 0) return;
  const dest = stops[stops.length - 1];
  const origin = stops[0];
  const waypoints = stops
    .slice(1, -1)
    .map((s) => `${s.latitude},${s.longitude}`)
    .join('|');
  const url =
    `https://www.google.com/maps/dir/?api=1` +
    `&origin=${origin.latitude},${origin.longitude}` +
    `&destination=${dest.latitude},${dest.longitude}` +
    (waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : '') +
    `&travelmode=driving`;
  void Linking.openURL(url);
}
