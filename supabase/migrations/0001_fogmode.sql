-- FOG MODE storage schema for Supabase (Postgres).
-- Run this in the Supabase SQL editor or via the Supabase CLI.

create table if not exists public.fogmode_items (
  pk text not null,
  sk text not null,
  gsi1pk text,
  gsi1sk text,
  gsi2pk text,
  gsi2sk text,
  gsi3pk text,
  gsi3sk text,
  ttl bigint,
  payload jsonb not null default '{}'::jsonb,
  primary key (pk, sk)
);

create index if not exists fogmode_items_gsi1 on public.fogmode_items (gsi1pk, gsi1sk);
create index if not exists fogmode_items_gsi2 on public.fogmode_items (gsi2pk, gsi2sk);
create index if not exists fogmode_items_gsi3 on public.fogmode_items (gsi3pk, gsi3sk);

-- Atomic counter used for per-user rate limiting.
create table if not exists public.fogmode_counters (
  pk text not null,
  sk text not null,
  count integer not null default 0,
  ttl bigint,
  primary key (pk, sk)
);

create or replace function public.increment_counter(p_pk text, p_sk text, p_ttl bigint)
returns integer
language plpgsql
security definer
as $$
declare new_count integer;
begin
  insert into public.fogmode_counters (pk, sk, count, ttl)
  values (p_pk, p_sk, 1, p_ttl)
  on conflict (pk, sk) do update
    set count = public.fogmode_counters.count + 1,
        ttl = coalesce(public.fogmode_counters.ttl, excluded.ttl)
  returning count into new_count;
  return new_count;
end;
$$;

-- The backend uses the service role key, which bypasses row level security.
-- Leave RLS disabled for these tables unless you add direct browser access.
alter table public.fogmode_items disable row level security;
alter table public.fogmode_counters disable row level security;

-- Grant access to the roles Supabase uses for API keys (legacy service_role and new secret keys).
grant usage on schema public to anon, authenticated, service_role;
grant all on table public.fogmode_items to service_role;
grant all on table public.fogmode_counters to service_role;
grant execute on function public.increment_counter(text, text, bigint) to service_role;
grant all on table public.fogmode_items to anon, authenticated;
grant all on table public.fogmode_counters to anon, authenticated;
grant execute on function public.increment_counter(text, text, bigint) to anon, authenticated;
