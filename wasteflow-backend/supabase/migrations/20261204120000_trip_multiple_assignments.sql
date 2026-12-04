-- A trip can cover several routes, vehicles and drivers.
-- route_id / vehicle_id / driver_id stay as the primary (first) entry of each list,
-- so existing readers (mobile app, scanner, waybills) keep working.
-- Safe to re-run.
ALTER TABLE public.collection_trips
  ADD COLUMN IF NOT EXISTS route_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS vehicle_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS driver_ids uuid[] NOT NULL DEFAULT '{}';

UPDATE public.collection_trips SET route_ids = ARRAY[route_id]
WHERE route_id IS NOT NULL AND cardinality(route_ids) = 0;
UPDATE public.collection_trips SET vehicle_ids = ARRAY[vehicle_id]
WHERE vehicle_id IS NOT NULL AND cardinality(vehicle_ids) = 0;
UPDATE public.collection_trips SET driver_ids = ARRAY[driver_id]
WHERE driver_id IS NOT NULL AND cardinality(driver_ids) = 0;

CREATE INDEX IF NOT EXISTS collection_trips_route_ids_idx ON public.collection_trips USING gin (route_ids);
CREATE INDEX IF NOT EXISTS collection_trips_vehicle_ids_idx ON public.collection_trips USING gin (vehicle_ids);
CREATE INDEX IF NOT EXISTS collection_trips_driver_ids_idx ON public.collection_trips USING gin (driver_ids);

-- Given the new primary id + list (and the old ones on UPDATE), return the list to store.
-- Writers that only set the single column (mobile app, scanner) keep the list in step.
CREATE OR REPLACE FUNCTION public.trip_sync_id_list(
  new_primary uuid, new_list uuid[], old_primary uuid, old_list uuid[], is_update boolean
) RETURNS uuid[]
LANGUAGE plpgsql IMMUTABLE
AS $$
DECLARE
  l uuid[] := COALESCE(new_list, '{}');
  unchanged boolean := is_update AND l = COALESCE(old_list, '{}');
BEGIN
  IF new_primary IS NOT NULL AND NOT (new_primary = ANY (l)) THEN
    -- Primary changed on its own: swap it in place of the old primary.
    IF unchanged AND old_primary IS NOT NULL THEN
      l := array_remove(l, old_primary);
    END IF;
    RETURN array_prepend(new_primary, l);
  ELSIF new_primary IS NULL AND unchanged THEN
    -- Primary cleared on its own: clear the list too.
    RETURN '{}';
  END IF;
  RETURN l;
END;
$$;

CREATE OR REPLACE FUNCTION public.collection_trips_sync_id_lists()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  upd boolean := TG_OP = 'UPDATE';
BEGIN
  IF upd THEN
    NEW.route_ids := public.trip_sync_id_list(NEW.route_id, NEW.route_ids, OLD.route_id, OLD.route_ids, true);
    NEW.vehicle_ids := public.trip_sync_id_list(NEW.vehicle_id, NEW.vehicle_ids, OLD.vehicle_id, OLD.vehicle_ids, true);
    NEW.driver_ids := public.trip_sync_id_list(NEW.driver_id, NEW.driver_ids, OLD.driver_id, OLD.driver_ids, true);
  ELSE
    NEW.route_ids := public.trip_sync_id_list(NEW.route_id, NEW.route_ids, NULL, NULL, false);
    NEW.vehicle_ids := public.trip_sync_id_list(NEW.vehicle_id, NEW.vehicle_ids, NULL, NULL, false);
    NEW.driver_ids := public.trip_sync_id_list(NEW.driver_id, NEW.driver_ids, NULL, NULL, false);
  END IF;
  NEW.route_id := COALESCE(NEW.route_id, NEW.route_ids[1]);
  NEW.vehicle_id := COALESCE(NEW.vehicle_id, NEW.vehicle_ids[1]);
  NEW.driver_id := COALESCE(NEW.driver_id, NEW.driver_ids[1]);
  RETURN NEW;
END;
$$;

-- Replaces the route-only trigger from an earlier draft of this migration, if it was applied.
DROP TRIGGER IF EXISTS collection_trips_sync_route_ids ON public.collection_trips;
DROP FUNCTION IF EXISTS public.collection_trips_sync_route_ids();

DROP TRIGGER IF EXISTS collection_trips_sync_id_lists ON public.collection_trips;
CREATE TRIGGER collection_trips_sync_id_lists
  BEFORE INSERT OR UPDATE OF route_id, route_ids, vehicle_id, vehicle_ids, driver_id, driver_ids
  ON public.collection_trips
  FOR EACH ROW EXECUTE FUNCTION public.collection_trips_sync_id_lists();
