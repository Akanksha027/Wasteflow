import { useEffect, useMemo, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";

const MAPBOX_TOKEN =
  (import.meta as any).env?.VITE_MAPBOX_TOKEN?.trim?.() ||
  (typeof process !== "undefined" ? process.env?.VITE_MAPBOX_TOKEN?.trim?.() : "") ||
  "";

export type DustbinPin = {
  id: string;
  name: string;
  qrCode?: string | null;
  latitude: number | null;
  longitude: number | null;
  detail?: string | null;
  /** dustbin = the registered bin/QR. device = the phone's current GPS. */
  kind?: "dustbin" | "device";
};

type Props = {
  pins: DustbinPin[];
  className?: string;
  emptyHint?: string;
};

function finitePair(lat: number | null, lng: number | null) {
  const latitude = lat == null ? NaN : Number(lat);
  const longitude = lng == null ? NaN : Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (ch) => {
    const map: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return map[ch] ?? ch;
  });
}

/** The dot marks the exact coordinate; the label and stem sit above it. */
const DOT_SIZE_PX = 10;

function markerElement(pin: DustbinPin & { latitude: number; longitude: number }) {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", pin.kind === "device" ? "Your location" : `Dustbin ${pin.qrCode || pin.name}`);
  el.style.cssText =
    "display:flex;flex-direction:column;align-items:center;gap:0;background:transparent;border:0;padding:0;cursor:pointer;";

  const label = document.createElement("span");
  const isDevice = pin.kind === "device";
  label.textContent = isDevice ? "You" : pin.qrCode || pin.name;
  label.style.cssText = [
    "max-width:140px",
    "overflow:hidden",
    "text-overflow:ellipsis",
    "white-space:nowrap",
    "background:#fff",
    "border:1px solid " + (isDevice ? "#2563eb" : "#ea580c"),
    "color:" + (isDevice ? "#1d4ed8" : "#9a3412"),
    "font:600 10px ui-monospace,SFMono-Regular,monospace",
    "padding:1px 5px",
    "border-radius:4px",
    "box-shadow:0 1px 2px rgba(0,0,0,.18)",
  ].join(";");

  const stem = document.createElement("span");
  stem.style.cssText = `width:2px;height:8px;background:${isDevice ? "#2563eb" : "#ea580c"};`;
  const dot = document.createElement("span");
  dot.style.cssText = `box-sizing:border-box;width:${DOT_SIZE_PX}px;height:${DOT_SIZE_PX}px;border-radius:999px;background:${isDevice ? "#2563eb" : "#ea580c"};border:2px solid #fff;box-shadow:0 1px 2px rgba(0,0,0,.3);`;

  el.append(label, stem, dot);
  return el;
}

export function DustbinPinMap({ pins, className, emptyHint }: Props) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const markersRef = useRef<mapboxgl.Marker[]>([]);
  const [mapFailed, setMapFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const hasToken = Boolean(MAPBOX_TOKEN);

  const placed = useMemo(
    () =>
      pins
        .map((pin) => {
          const coords = finitePair(pin.latitude, pin.longitude);
          return coords ? { ...pin, ...coords } : null;
        })
        .filter((pin): pin is DustbinPin & { latitude: number; longitude: number } => pin != null),
    [pins],
  );

  const dustbinPins = pins.filter((pin) => pin.kind !== "device");
  const placedDustbins = placed.filter((pin) => pin.kind !== "device");
  const missing = dustbinPins.length - placedDustbins.length;
  const pinKey = placed.map((p) => `${p.id}:${p.latitude}:${p.longitude}:${p.qrCode ?? ""}:${p.kind ?? ""}`).join("|");

  useEffect(() => {
    if (!hasToken || !mapContainer.current || mapRef.current || mapFailed || placed.length === 0) return;
    try {
      mapboxgl.accessToken = MAPBOX_TOKEN;
      const map = new mapboxgl.Map({
        container: mapContainer.current,
        style: "mapbox://styles/mapbox/streets-v12",
        center: [placed[0].longitude, placed[0].latitude],
        zoom: 14,
      });
      map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-right");
      map.on("error", () => setMapFailed(true));
      map.on("load", () => {
        map.resize();
        setReady(true);
      });
      const t1 = window.setTimeout(() => map.resize(), 120);
      const t2 = window.setTimeout(() => map.resize(), 400);
      mapRef.current = map;
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
        markersRef.current.forEach((m) => m.remove());
        markersRef.current = [];
        try {
          map.remove();
        } catch {
          /* ignore */
        }
        mapRef.current = null;
        setReady(false);
      };
    } catch (err) {
      console.error(err);
      setMapFailed(true);
    }
  }, [hasToken, mapFailed, placed.length > 0]);

  const placedRef = useRef(placed);
  placedRef.current = placed;

  useEffect(() => {
    const map = mapRef.current;
    const current = placedRef.current;
    if (!map || !ready) return;
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    if (current.length === 0) return;

    const bounds = new mapboxgl.LngLatBounds();
    for (const pin of current) {
      const popup = new mapboxgl.Popup({ offset: 18, closeButton: false }).setHTML(
        `<div style="font:13px system-ui,sans-serif;line-height:1.35">
          <strong>${escapeHtml(pin.kind === "device" ? "Your GPS" : pin.name)}</strong>
          ${
            pin.kind === "device"
              ? ""
              : `<div style="font-family:ui-monospace,monospace;font-size:12px;margin-top:2px">QR ${escapeHtml(pin.qrCode || "—")}</div>`
          }
          ${pin.detail ? `<div style="color:#57534e;margin-top:2px">${escapeHtml(pin.detail)}</div>` : ""}
          <div style="font-family:ui-monospace,monospace;font-size:11px;margin-top:4px">${pin.latitude.toFixed(6)}, ${pin.longitude.toFixed(6)}</div>
        </div>`,
      );
      const marker = new mapboxgl.Marker({ element: markerElement(pin), anchor: "bottom", offset: [0, DOT_SIZE_PX / 2] })
        .setLngLat([pin.longitude, pin.latitude])
        .setPopup(popup)
        .addTo(map);
      markersRef.current.push(marker);
      bounds.extend([pin.longitude, pin.latitude]);
    }

    if (current.length === 1) {
      map.flyTo({ center: [current[0].longitude, current[0].latitude], zoom: 16 });
    } else {
      map.fitBounds(bounds, { padding: 48, maxZoom: 16, duration: 400 });
    }
  }, [pinKey, ready]);

  if (placed.length === 0) {
    return (
      <div className={`rounded-lg border border-dashed p-4 text-sm text-muted-foreground ${className ?? ""}`}>
        {emptyHint ?? "No dustbin has a pinned location yet. Edit a dustbin and drop the pin on the map."}
      </div>
    );
  }

  if (!hasToken || mapFailed) {
    return (
      <div className={`space-y-2 rounded-lg border p-4 text-sm ${className ?? ""}`}>
        <p className="text-muted-foreground">
          Map couldn’t load. These dustbin and QR locations are still saved:
        </p>
        <ul className="space-y-1 font-mono text-xs">
          {placed.map((pin) => (
            <li key={pin.id}>
              {pin.kind === "device" ? "You" : pin.qrCode || pin.name}: {pin.latitude.toFixed(6)}, {pin.longitude.toFixed(6)}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className={className}>
      <div ref={mapContainer} className="h-72 w-full overflow-hidden rounded-lg border sm:h-80" />
      <p className="mt-2 text-xs text-muted-foreground">
        {placedDustbins.length} dustbin{placedDustbins.length === 1 ? "" : "s"} pinned
        {missing > 0 ? ` · ${missing} without a location` : ""}. Each pin is labeled with its QR code.
      </p>
    </div>
  );
}
