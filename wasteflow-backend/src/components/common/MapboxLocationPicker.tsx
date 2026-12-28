import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MapPin } from "lucide-react";
import {
  TIRUPATI,
  kmFromTirupati,
  parseCoordinates,
  retrievePlace,
  searchPlaces,
  type LatLng,
  type PlaceSuggestion,
} from "@/lib/map-search";

const MAPBOX_TOKEN =
  (import.meta as any).env?.VITE_MAPBOX_TOKEN?.trim?.() ||
  (typeof process !== "undefined" ? process.env?.VITE_MAPBOX_TOKEN?.trim?.() : "") ||
  "";

/** A pin further out than this is probably a same-named place in another city. */
const FAR_KM = 50;

/** Mapbox bills a search and its pick together when they share a session id. */
const newSession = () => crypto.randomUUID();

export type MapboxLocationValue = {
  latitude: number | null;
  longitude: number | null;
  address?: string;
};

type Props = {
  latitude: number | null;
  longitude: number | null;
  onChange: (value: MapboxLocationValue) => void;
  /** Text now in the form's Address box. A picked place never replaces what someone typed there. */
  currentAddress: string;
  /** Shown on the pin so the QR stays attached to this exact point. */
  markerLabel?: string;
  className?: string;
};

export function MapboxLocationPicker({
  latitude,
  longitude,
  onChange,
  currentAddress,
  markerLabel,
  className,
}: Props) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markerRef = useRef<mapboxgl.Marker | null>(null);
  const attachRef = useRef<((lngLat: { lng: number; lat: number }) => void) | null>(null);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const [openSug, setOpenSug] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const sessionRef = useRef("");
  if (!sessionRef.current) sessionRef.current = newSession();
  /** Text put in the box by a pick, so it is not searched again. */
  const pickedRef = useRef("");
  const pickSeqRef = useRef(0);
  const autoAddressRef = useRef("");
  const currentAddressRef = useRef(currentAddress);
  currentAddressRef.current = currentAddress;

  const [mapFailed, setMapFailed] = useState(false);

  const hasToken = Boolean(MAPBOX_TOKEN);

  const lat = latitude != null && Number.isFinite(latitude) ? latitude : TIRUPATI.lat;
  const lng = longitude != null && Number.isFinite(longitude) ? longitude : TIRUPATI.lng;

  useEffect(() => {
    if (!hasToken || !mapContainer.current || mapRef.current || mapFailed) return;

    try {
      mapboxgl.accessToken = MAPBOX_TOKEN;
      const map = new mapboxgl.Map({
        container: mapContainer.current,
        style: "mapbox://styles/mapbox/streets-v12",
        center: [lng, lat],
        zoom: 14,
      });
      map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-right");

      const hasSaved =
        latitude != null &&
        longitude != null &&
        Number.isFinite(latitude) &&
        Number.isFinite(longitude);

      const attachMarker = (lngLat: { lng: number; lat: number }) => {
        if (!markerRef.current) {
          const marker = new mapboxgl.Marker({ draggable: true, color: "#ea580c" })
            .setLngLat([lngLat.lng, lngLat.lat])
            .addTo(map);
          if (markerLabel) {
            marker.setPopup(
              new mapboxgl.Popup({ offset: 16, closeButton: false }).setText(markerLabel),
            );
          }
          marker.on("dragend", () => {
            const pos = marker.getLngLat();
            onChange({
              latitude: Number(pos.lat.toFixed(6)),
              longitude: Number(pos.lng.toFixed(6)),
            });
          });
          markerRef.current = marker;
        } else {
          markerRef.current.setLngLat([lngLat.lng, lngLat.lat]);
        }
      };

      attachRef.current = attachMarker;
      if (hasSaved) attachMarker({ lng, lat });

      map.on("click", (e) => {
        attachMarker(e.lngLat);
        onChange({
          latitude: Number(e.lngLat.lat.toFixed(6)),
          longitude: Number(e.lngLat.lng.toFixed(6)),
        });
      });

      map.on("error", () => setMapFailed(true));

      map.on("load", () => {
        map.resize();
      });

      // Dialog/layout may mount with 0 size — resize shortly after
      const t1 = window.setTimeout(() => map.resize(), 100);
      const t2 = window.setTimeout(() => map.resize(), 400);

      mapRef.current = map;

      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
        try {
          markerRef.current?.remove();
          map.remove();
        } catch {
          /* ignore */
        }
        mapRef.current = null;
        markerRef.current = null;
        attachRef.current = null;
      };
    } catch (err) {
      console.error(err);
      setMapFailed(true);
    }
    // init once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasToken, mapFailed]);

  // Sync external lat/lng into map/marker. Creates the pin if search or typed coords arrive first.
  useEffect(() => {
    if (!mapRef.current || !attachRef.current) return;
    if (latitude == null || longitude == null) return;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const cur = markerRef.current?.getLngLat();
    if (cur && Math.abs(cur.lat - latitude) < 1e-6 && Math.abs(cur.lng - longitude) < 1e-6) return;
    attachRef.current({ lng: longitude, lat: latitude });
    mapRef.current.flyTo({ center: [longitude, latitude], zoom: Math.max(mapRef.current.getZoom(), 15) });
  }, [latitude, longitude]);

  useEffect(() => {
    if (!markerRef.current || !markerLabel) return;
    markerRef.current.setPopup(
      new mapboxgl.Popup({ offset: 16, closeButton: false }).setText(markerLabel),
    );
  }, [markerLabel]);

  useEffect(() => {
    const text = query.trim();
    setSearchNote(null);
    if (!hasToken || text.length < 2 || text === pickedRef.current) {
      setSuggestions([]);
      setSearching(false);
      return;
    }
    const typed = parseCoordinates(text);
    if (typed) {
      const label = `${typed.lat}, ${typed.lng}`;
      setSuggestions([
        { id: "coordinates", name: `Pin at ${label}`, detail: "Exact coordinates", address: "", point: typed },
      ]);
      setSearching(false);
      setOpenSug(true);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const found = await searchPlaces(text, MAPBOX_TOKEN, sessionRef.current, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setSuggestions(found);
        setOpenSug(true);
        if (found.length === 0) {
          setSearchNote("No match found. Paste the coordinates from Google Maps, or click the map to drop the pin.");
        }
      } catch (err) {
        if (ctrl.signal.aborted) return;
        console.error(err);
        setSuggestions([]);
        setSearchNote("Search is not working right now. Paste coordinates, or click the map to drop the pin.");
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 280);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, hasToken]);

  /** Fills Address only when it is empty or still holds what an earlier pick put there. */
  function addressToFill(address: string) {
    if (!address) return {};
    const current = currentAddressRef.current.trim();
    if (current && current !== autoAddressRef.current) return {};
    autoAddressRef.current = address.trim();
    return { address };
  }

  function placePin(point: LatLng, address = "") {
    onChange({
      latitude: Number(point.lat.toFixed(6)),
      longitude: Number(point.lng.toFixed(6)),
      ...addressToFill(address),
    });
    attachRef.current?.(point);
    mapRef.current?.flyTo({ center: [point.lng, point.lat], zoom: 16 });
  }

  function showPicked(text: string) {
    pickedRef.current = text.trim();
    setQuery(text);
    setOpenSug(false);
    setSuggestions([]);
  }

  async function pickSuggestion(s: PlaceSuggestion) {
    if (s.point) {
      showPicked(s.address || `${s.point.lat}, ${s.point.lng}`);
      placePin(s.point, s.address);
      return;
    }
    showPicked(s.address);
    const pick = ++pickSeqRef.current;
    try {
      const point = await retrievePlace(s.id, MAPBOX_TOKEN, sessionRef.current);
      if (pick === pickSeqRef.current) placePin(point, s.address);
    } catch (err) {
      console.error(err);
      if (pick !== pickSeqRef.current) return;
      setSearchNote("Could not get that place's location. Paste its coordinates, or click the map.");
    } finally {
      sessionRef.current = newSession();
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>) {
    const point = parseCoordinates(e.clipboardData.getData("text"));
    if (!point) return;
    e.preventDefault();
    pickSeqRef.current += 1;
    showPicked(`${point.lat}, ${point.lng}`);
    placePin(point);
  }

  const pinKm =
    latitude != null && longitude != null ? kmFromTirupati({ lat: latitude, lng: longitude }) : 0;
  const farNote =
    pinKm > FAR_KM ? (
      <p className="text-xs text-destructive">
        This pin is about {Math.round(pinKm).toLocaleString("en-IN")} km from Tirupati. Check that it is the right place.
      </p>
    ) : null;

  if (!hasToken || mapFailed) {
    return (
      <div className={`space-y-2 rounded-lg border border-dashed p-4 ${className ?? ""}`}>
        <Label>Location on map</Label>
        <p className="text-sm text-muted-foreground">
          {mapFailed
            ? "Map couldn’t load in this browser. Enter latitude / longitude below."
            : (
              <>
                Add <code className="rounded bg-muted px-1">VITE_MAPBOX_TOKEN</code> to your ERP{" "}
                <code className="rounded bg-muted px-1">.env</code> (and Vercel env), then redeploy. Until then you can
                still type latitude / longitude below.
              </>
            )}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="manual-lat">Latitude</Label>
            <Input
              id="manual-lat"
              inputMode="decimal"
              onPaste={handlePaste}
              value={latitude ?? ""}
              onChange={(e) =>
                onChange({
                  latitude: e.target.value ? Number(e.target.value) : null,
                  longitude,
                })
              }
              placeholder="13.6288"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="manual-lng">Longitude</Label>
            <Input
              id="manual-lng"
              inputMode="decimal"
              onPaste={handlePaste}
              value={longitude ?? ""}
              onChange={(e) =>
                onChange({
                  latitude,
                  longitude: e.target.value ? Number(e.target.value) : null,
                })
              }
              placeholder="79.4192"
            />
          </div>
        </div>
        {farNote}
      </div>
    );
  }

  return (
    <div className={`space-y-2 ${className ?? ""}`}>
      <Label>Location on map</Label>
      <div className="relative">
        <div className="pointer-events-none absolute left-3 top-1/2 z-10 -translate-y-1/2 text-muted-foreground">
          <MapPin className="size-4" />
        </div>
        <Input
          className="pl-9"
          placeholder="Search a place, or paste coordinates (13.6288, 79.4192)"
          value={query}
          onChange={(e) => {
            pickedRef.current = "";
            pickSeqRef.current += 1;
            setQuery(e.target.value);
          }}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // Enter picks the top result instead of submitting the whole form.
            e.preventDefault();
            if (openSug && suggestions[0]) void pickSuggestion(suggestions[0]);
          }}
          onFocus={() => suggestions.length && setOpenSug(true)}
          onBlur={() => setTimeout(() => setOpenSug(false), 180)}
          autoComplete="off"
        />
        {searching ? (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">Searching…</span>
        ) : null}
        {openSug && suggestions.length > 0 ? (
          <ul className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-md border bg-popover shadow-md">
            {suggestions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="w-full px-3 py-2 text-left text-sm hover:bg-muted"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void pickSuggestion(s)}
                >
                  <span className="block font-medium">{s.name}</span>
                  {s.detail ? <span className="block text-xs text-muted-foreground">{s.detail}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {searchNote ? <p className="text-xs text-destructive">{searchNote}</p> : null}
      {farNote}

      <div ref={mapContainer} className="h-56 w-full overflow-hidden rounded-lg border sm:h-64" />

      <p className="text-xs text-muted-foreground">
        Search a place, or click the map and drag the pin. That exact point is saved as the dustbin and QR location
        {markerLabel ? ` (${markerLabel})` : ""}:{" "}
        <span className="font-mono">
          {latitude != null && longitude != null
            ? `${Number(latitude).toFixed(6)}, ${Number(longitude).toFixed(6)}`
            : "not pinned yet"}
        </span>
      </p>
    </div>
  );
}
