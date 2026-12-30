-- سجل فتح التطبيق: كل مرة حد يفتح Planet Software بنسجّل الجهاز والوقت والـ IP
-- شغّل السكربت ده في SQL Editor مرة واحدة.

create table if not exists public.app_opens (
  id bigserial primary key,
  opened_at timestamptz not null default now(),
  ip text,
  country text,
  user_agent text,
  platform text,
  screen text,
  language text,
  timezone text,
  device_id text,
  device_label text,
  role text,
  username text,
  page text
);

create index if not exists app_opens_opened_at_idx on public.app_opens (opened_at desc);
create index if not exists app_opens_device_id_idx on public.app_opens (device_id);

-- السيرفر بس هو اللي بيقرا ويكتب: المتصفح بيعدي على الـ edge function
alter table public.app_opens enable row level security;
revoke all on public.app_opens from anon, authenticated;
grant select, insert, update, delete on public.app_opens to service_role;
grant usage, select on sequence public.app_opens_id_seq to service_role;
