-- Swar Type — Supabase Database Schema & Row Level Security (RLS) Policies
-- Run in Supabase Dashboard -> SQL Editor (or automatically via Supabase Management API).

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  display_name text not null default '',
  photo_url text not null default '',
  language text not null default 'auto',
  quick_mode text not null default 'clean',
  stats jsonb not null default '{"totalWords":0,"dailyWords":0,"dailyDate":""}'::jsonb,
  legal_accepted boolean not null default false,
  legal_accepted_at timestamptz,
  legal_version text not null default '2027-01-02',
  is_pro boolean not null default false,
  subscription_tier text not null default 'free',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.notes (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  ts bigint not null default (extract(epoch from now()) * 1000)::bigint,
  app_id text not null default 'docs',
  mode text not null default 'clean',
  lang text not null default 'en',
  raw text not null default '',
  cleaned text not null default '',
  fillers_removed integer not null default 0,
  corrections integer not null default 0,
  dictionary_hits integer not null default 0,
  snippets_expanded jsonb not null default '[]'::jsonb,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notes_user_ts_idx on public.notes (user_id, ts desc);

create table if not exists public.dictionary (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  term text not null,
  alias text not null default '',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists dictionary_user_idx on public.dictionary (user_id);

create table if not exists public.snippets (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  trigger text not null,
  expansion text not null default '',
  category text not null default 'General',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists snippets_user_idx on public.snippets (user_id);

-- Enable Row Level Security (strict owner-only access)
alter table public.profiles enable row level security;
alter table public.notes enable row level security;
alter table public.dictionary enable row level security;
alter table public.snippets enable row level security;

-- Profiles policies
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (auth.uid() = id and is_pro = false and subscription_tier = 'free');

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id)
  with check (auth.uid() = id and is_pro = (select p.is_pro from public.profiles p where p.id = auth.uid()) and subscription_tier = (select p.subscription_tier from public.profiles p where p.id = auth.uid()));

-- Notes policies
drop policy if exists "notes_all_own" on public.notes;
create policy "notes_all_own" on public.notes
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Dictionary policies
drop policy if exists "dictionary_all_own" on public.dictionary;
create policy "dictionary_all_own" on public.dictionary
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Snippets policies
drop policy if exists "snippets_all_own" on public.snippets;
create policy "snippets_all_own" on public.snippets
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Automatically create profile row on signup
create or replace function public.handle_new_swar_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, display_name, legal_accepted, legal_accepted_at, legal_version)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'display_name', split_part(coalesce(new.email, ''), '@', 1)),
    coalesce((new.raw_user_meta_data->>'legal_accepted')::boolean, false),
    now(),
    coalesce(new.raw_user_meta_data->>'legal_version', '2027-01-02')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_swar on auth.users;
create trigger on_auth_user_created_swar
  after insert on auth.users
  for each row execute procedure public.handle_new_swar_user();
