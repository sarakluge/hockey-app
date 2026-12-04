begin;

-- Recreated sessions must be distinguishable from older IndexedDB snapshots,
-- even when their revision starts over or has already overtaken the old one.
alter table public.shot_sessions
  add column instance_id uuid not null default gen_random_uuid();

-- shot_snapshot already serializes the session with to_jsonb(s).
commit;
