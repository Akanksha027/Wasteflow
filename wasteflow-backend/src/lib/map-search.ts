/** Tirupati: default map centre, and the point search results are biased towards. */
export const TIRUPATI = { lat: 13.6288, lng: 79.4192 };

export type LatLng = { lat: number; lng: number };

export type PlaceSuggestion = {
  id: string;
  name: string;
  detail: string;
  address: string;
  /** Missing for Search Box results: those need a retrievePlace() call. */
  point?: LatLng;
};

/** Straight-line distance from Tirupati, in km. */
export function kmFromTirupati(p: LatLng): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((p.lat - TIRUPATI.lat) * rad) / 2) ** 2 +
    Math.cos(p.lat * rad) *
      Math.cos(TIRUPATI.lat * rad) *
      Math.sin(((p.lng - TIRUPATI.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const inIndia = (p: LatLng) => p.lat >= 6 && p.lat <= 38 && p.lng >= 68 && p.lng <= 98;

/**
 * Reads "13.6288, 79.4192", "(13.6288 79.4192)" or "13.6288° N, 79.4192° E".
 * Order is lat, lng (as Google Maps copies it); a reversed pair is swapped when only that
 * lands in India. Returns null for anything else, so ordinary searches are unaffected.
 */
export function parseCoordinates(text: string): LatLng | null {
  const m = text
    .trim()
    .match(
      /^\(?\s*(-?\d{1,3}\.\d+)\s*°?\s*([NSEW])?(?:\s*[,;]\s*|\s+)(-?\d{1,3}\.\d+)\s*°?\s*([NSEW])?\s*\)?$/i,
    );
  if (!m) return null;
  const read = (value: string, hemi?: string) =>
    /^[SW]$/i.test(hemi ?? "") ? -Math.abs(Number(value)) : Number(value);
  const a = read(m[1] ?? "", m[2]);
  const b = read(m[3] ?? "", m[4]);

  let point: LatLng = { lat: a, lng: b };
  const swapped: LatLng = { lat: b, lng: a };
  if (/^[EW]$/i.test(m[2] ?? "") || (!m[2] && !inIndia(point) && inIndia(swapped))) point = swapped;

  if (Math.abs(point.lat) > 90 || Math.abs(point.lng) > 180) return null;
  return point;
}

async function getJson(url: string, signal?: AbortSignal): Promise<any> {
  const res = await fetch(url, signal ? { signal } : {});
  if (!res.ok) throw new Error(`Mapbox search failed (${res.status})`);
  return res.json();
}

const SEARCH_BOX = "https://api.mapbox.com/search/searchbox/v1";

async function searchBox(query: string, token: string, session: string, signal: AbortSignal) {
  const params = new URLSearchParams({
    q: query,
    access_token: token,
    session_token: session,
    country: "in",
    language: "en",
    limit: "8",
    proximity: `${TIRUPATI.lng},${TIRUPATI.lat}`,
    types: "poi,address,street,neighborhood,locality,place,postcode",
  });
  const json = await getJson(`${SEARCH_BOX}/suggest?${params}`, signal);
  return ((json?.suggestions ?? []) as any[]).map((s): PlaceSuggestion => {
    const detail: string = s.full_address || s.place_formatted || "";
    return {
      id: s.mapbox_id,
      name: s.name,
      detail,
      address: detail.startsWith(s.name) ? detail : [s.name, detail].filter(Boolean).join(", "),
    };
  });
}

async function geocode(query: string, token: string, signal: AbortSignal) {
  const params = new URLSearchParams({
    access_token: token,
    autocomplete: "true",
    limit: "6",
    country: "in",
    proximity: `${TIRUPATI.lng},${TIRUPATI.lat}`,
    types: "address,place,locality,neighborhood",
  });
  const json = await getJson(
    `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?${params}`,
    signal,
  );
  return ((json?.features ?? []) as any[]).map(
    (f): PlaceSuggestion => ({
      id: f.id,
      name: f.text ?? f.place_name,
      detail: f.place_name,
      address: f.place_name,
      point: { lng: f.center[0], lat: f.center[1] },
    }),
  );
}

/**
 * Businesses and landmarks come from the Search Box API (Geocoding v5 no longer has them).
 * Geocoding stays as the fallback for streets and areas if Search Box fails or finds nothing.
 */
export async function searchPlaces(
  query: string,
  token: string,
  session: string,
  signal: AbortSignal,
): Promise<PlaceSuggestion[]> {
  try {
    const found = await searchBox(query, token, session, signal);
    if (found.length > 0) return found;
  } catch (err) {
    if (signal.aborted) throw err;
    console.warn("Search Box lookup failed, trying geocoding:", err);
  }
  return geocode(query, token, signal);
}

export async function retrievePlace(id: string, token: string, session: string): Promise<LatLng> {
  const params = new URLSearchParams({ access_token: token, session_token: session });
  const json = await getJson(`${SEARCH_BOX}/retrieve/${encodeURIComponent(id)}?${params}`);
  const center = json?.features?.[0]?.geometry?.coordinates;
  if (!Array.isArray(center)) throw new Error("Place has no coordinates");
  return { lng: center[0], lat: center[1] };
}
