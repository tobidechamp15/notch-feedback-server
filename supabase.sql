-- Run once in Supabase: SQL Editor -> New query -> paste -> Run.
create table if not exists public.feedback (
  id         uuid primary key default gen_random_uuid(),
  at         timestamptz not null default now(),
  sent_at    timestamptz,
  rating     smallint check (rating between 1 and 5),
  message    text not null default '' check (char_length(message) <= 2000),
  version    text,
  os         text,
  arch       text,
  client_id  text
);
create index if not exists feedback_at_idx on public.feedback (at);

-- Row Level Security on with no policies: the public (anon) key can neither read nor write.
-- Only the feedback server, which uses the service_role key, can.
alter table public.feedback enable row level security;
