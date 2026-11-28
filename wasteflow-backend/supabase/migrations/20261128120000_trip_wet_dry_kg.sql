-- Trip-level wet / dry waste totals for dashboard editing after collection
ALTER TABLE public.collection_trips
  ADD COLUMN IF NOT EXISTS wet_collected_kg numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dry_collected_kg numeric NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.collection_trips.wet_collected_kg IS 'Wet / biodegradable waste collected for the trip (kg)';
COMMENT ON COLUMN public.collection_trips.dry_collected_kg IS 'Dry / recyclable waste collected for the trip (kg)';
