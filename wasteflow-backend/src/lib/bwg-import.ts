import { supabase } from "@/integrations/supabase/client";
import { nextBwgNumbers } from "@/lib/bwg-codes";
import { kmFromTirupati, parseCoordinates } from "@/lib/map-search";

export const BWG_CATEGORIES = [
  "Hotel",
  "Restaurant",
  "Mall",
  "Residential Complex",
  "Hospital",
  "Educational",
  "Industrial",
  "IT Park",
  "Market",
  "Community",
  "Convention",
  "Warehouse",
  "Other",
];
const FREQUENCIES = ["daily", "alternate", "weekly", "on_call"];
export const MAX_IMPORT_ROWS = 500;
const FAR_KM = 50;

/** One example row; rows starting with EXAMPLE are never imported. */
export const TEMPLATE_ROWS = [
  {
    "Establishment Name": "EXAMPLE - delete this row",
    Category: "Restaurant",
    "Owner / Contact": "Ravi Kumar",
    Phone: "9876543210",
    Email: "",
    Address: "Tirumala Bypass Road, Tirupati",
    Ward: "18",
    "Route Code": "R1",
    Coordinates: "13.6288, 79.4192",
    "Daily Expected (kg)": "40",
    Frequency: "daily",
    "Waste Types": "WET, DRY",
    Notes: "",
  },
];

/** Accepted headings, compared without case, spaces or punctuation. */
const COLUMNS: Record<string, string[]> = {
  name: ["establishmentname", "establishment", "name", "hotelname", "restaurantname", "hotelrestaurantname", "businessname", "generatorname"],
  category: ["category", "type"],
  owner_name: ["ownercontact", "owner", "ownername", "contact", "contactperson", "contactname"],
  phone: ["phone", "phonenumber", "mobile", "mobilenumber", "mobileno", "phoneno", "contactnumber"],
  email: ["email", "emailid", "emailaddress"],
  address: ["address", "fulladdress"],
  ward: ["ward", "wardno", "wardnumber"],
  route: ["routecode", "route", "routename", "assignedroute"],
  coordinates: ["coordinates", "latlong", "latlng", "gps", "location", "googlemapscoordinates"],
  latitude: ["latitude", "lat"],
  longitude: ["longitude", "long", "lng", "lon"],
  daily_expected_kg: ["dailyexpectedkg", "expectedkg", "dailyexpectedwastekg", "dailykg", "expected"],
  frequency: ["frequency", "collectionfrequency"],
  waste: ["wastetypes", "wastetype", "waste"],
  notes: ["notes", "remarks"],
};

const squash = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

export type ImportRow = {
  id: string;
  /** Row number as shown in Excel. */
  line: number;
  values: {
    name: string;
    category: string;
    owner_name: string | null;
    phone: string | null;
    email: string | null;
    address: string | null;
    ward: string | null;
    latitude: number | null;
    longitude: number | null;
    daily_expected_kg: number;
    frequency: string;
    route_id: string | null;
    waste_type_codes: string[];
    notes: string | null;
    status: string;
  };
  routeCode: string | null;
  errors: string[];
  warnings: string[];
  /** Same name as a saved dustbin or an earlier row. Left out unless the user ticks it. */
  duplicate: boolean;
  selected: boolean;
};

export type ImportContext = {
  existing: { name: string; bwg_code: string }[];
  routes: { id: string; route_code: string; name: string }[];
  wasteTypes: { code: string; name: string }[];
};

export function buildImportRows(cells: string[][], ctx: ImportContext): ImportRow[] {
  const headerAt = cells.findIndex((r) => r.some((c) => COLUMNS["name"]!.includes(squash(c))));
  if (headerAt < 0) {
    throw new Error('Could not find an "Establishment Name" column. Download the template and use its headings.');
  }
  const header = cells[headerAt]!.map(squash);
  const at = Object.fromEntries(
    Object.entries(COLUMNS).map(([key, names]) => [key, header.findIndex((h) => names.includes(h))]),
  );
  const known = new Map(ctx.existing.map((b) => [squash(b.name), b.bwg_code]));
  const seen = new Map<string, number>();
  const rows: ImportRow[] = [];

  cells.forEach((row, index) => {
    if (index <= headerAt || row.every((c) => !c)) return;
    const get = (key: string) => (at[key]! >= 0 ? (row[at[key]!] ?? "").trim() : "");
    const name = get("name").replace(/\s+/g, " ");
    if (/^example\b/i.test(name)) return;

    const line = index + 1;
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!name) errors.push("Establishment name is missing");

    let category = BWG_CATEGORIES.find((c) => squash(c) === squash(get("category")));
    if (!category) {
      if (get("category")) warnings.push(`Category "${get("category")}" saved as Other`);
      category = "Other";
    }

    let latitude: number | null = null;
    let longitude: number | null = null;
    const typed = get("coordinates") || [get("latitude"), get("longitude")].filter(Boolean).join(", ");
    if (typed) {
      // Whole-number degrees are valid here too, so give the parser a decimal point.
      const point = parseCoordinates(typed.replace(/(^|[\s,;(])(-?\d{1,3})(?=$|[\s,;)])/g, "$1$2.0"));
      if (!point) errors.push(`Coordinates "${typed}" are not valid. Use 13.6288, 79.4192`);
      else {
        latitude = Number(point.lat.toFixed(6));
        longitude = Number(point.lng.toFixed(6));
        const km = kmFromTirupati(point);
        if (km > FAR_KM) warnings.push(`Pin is ${Math.round(km).toLocaleString("en-IN")} km from Tirupati`);
      }
    } else warnings.push("Needs a map pin");

    const kgText = get("daily_expected_kg").replace(/,/g, "").replace(/\s*kgs?$/i, "");
    const daily = kgText ? Number(kgText) : 0;
    if (!Number.isFinite(daily) || daily < 0) errors.push(`Daily expected "${kgText}" is not a number`);

    let frequency = get("frequency").toLowerCase().replace(/[\s-]+/g, "_") || "daily";
    if (!FREQUENCIES.includes(frequency)) {
      warnings.push(`Frequency "${get("frequency")}" saved as daily`);
      frequency = "daily";
    }

    const routeText = get("route");
    const route = routeText
      ? ctx.routes.find((r) => squash(r.route_code) === squash(routeText) || squash(r.name) === squash(routeText))
      : undefined;
    if (routeText && !route) warnings.push(`Route "${routeText}" not found, saved without a route`);

    const waste: string[] = [];
    for (const part of get("waste").split(/[,;|]+/).map((p) => p.trim()).filter(Boolean)) {
      const match = ctx.wasteTypes.find((w) => squash(w.code) === squash(part) || squash(w.name) === squash(part));
      if (match) {
        if (!waste.includes(match.code)) waste.push(match.code);
      } else warnings.push(`Waste type "${part}" not found, left out`);
    }

    const key = squash(name);
    let duplicate = false;
    if (key && known.has(key)) {
      duplicate = true;
      warnings.unshift(`Already saved as ${known.get(key)}`);
    } else if (key && seen.has(key)) {
      duplicate = true;
      warnings.unshift(`Same name as row ${seen.get(key)}`);
    } else if (key) seen.set(key, line);

    rows.push({
      id: crypto.randomUUID(),
      line,
      values: {
        name,
        category,
        owner_name: get("owner_name") || null,
        phone: get("phone") || null,
        email: get("email") || null,
        address: get("address") || null,
        ward: get("ward") || null,
        latitude,
        longitude,
        daily_expected_kg: errors.length ? 0 : daily,
        frequency,
        route_id: route?.id ?? null,
        waste_type_codes: waste,
        notes: get("notes") || null,
        status: "active",
      },
      routeCode: route?.route_code ?? null,
      errors,
      warnings,
      duplicate,
      selected: errors.length === 0 && !duplicate,
    });
  });
  return rows;
}

/**
 * Saves the rows in one request, so either all are saved or none. The ids were chosen when the
 * file was read, so pressing Import again after a lost connection does not add them twice.
 */
export async function importBwgs(rows: ImportRow[]) {
  const ids = rows.map((r) => r.id);
  for (let attempt = 0; ; attempt += 1) {
    const { data: used, error: codeErr } = await supabase
      .from("bwgs")
      .select("bwg_code, qr_code")
      .order("created_at", { ascending: false })
      .limit(1000);
    if (codeErr) throw codeErr;
    const taken: { bwg_code: string; qr_code: string }[] = [...used];
    const values = rows.map((r) => {
      const codes = nextBwgNumbers(taken);
      taken.push(codes);
      return { id: r.id, ...r.values, ...codes };
    });
    const { error } = await supabase
      .from("bwgs")
      .upsert(values as never, { onConflict: "id", ignoreDuplicates: true });
    if (!error) break;
    // Someone else took one of these codes at the same moment: number them again.
    if (error.code !== "23505" || attempt >= 4) throw error;
  }

  // Read back, because an earlier attempt may have saved them under other codes.
  const saved: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase
      .from("bwgs")
      .select("id, name, bwg_code, qr_code, ward, address, route_id, routes(route_code)")
      .in("id", ids.slice(i, i + 100))
      .order("bwg_code");
    if (error) throw error;
    saved.push(...data);
  }
  saved.sort((a, b) => String(a.bwg_code).localeCompare(String(b.bwg_code), undefined, { numeric: true }));

  let routeError: string | null = null;
  try {
    await addRouteStops(saved);
  } catch (err: any) {
    routeError = err?.message ?? "unknown error";
  }
  return { saved, routeError };
}

async function addRouteStops(saved: { id: string; route_id: string | null }[]) {
  const routeIds = [...new Set(saved.map((b) => b.route_id).filter((r): r is string => !!r))];
  const stops: { route_id: string; bwg_id: string; stop_order: number }[] = [];
  for (const routeId of routeIds) {
    const { data, error } = await supabase.from("route_stops").select("bwg_id, stop_order").eq("route_id", routeId);
    if (error) throw error;
    const have = new Set(data.map((s) => s.bwg_id));
    let order = Math.max(0, ...data.map((s) => s.stop_order ?? 0));
    for (const b of saved) {
      if (b.route_id !== routeId || have.has(b.id)) continue;
      order += 1;
      stops.push({ route_id: routeId, bwg_id: b.id, stop_order: order });
    }
  }
  if (stops.length === 0) return;
  const { error } = await supabase.from("route_stops").insert(stops as never);
  if (error) throw error;
}
