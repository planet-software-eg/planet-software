-- إشعارات الموبايل (Web Push) لتطبيق Planet Software
-- شغّل السكربت ده في SQL Editor مرة واحدة. السر الحقيقي بيتحط مكان <PUSH_WEBHOOK_SECRET>
-- وهو نفسه اللي في secrets الـ edge function باسم PUSH_WEBHOOK_SECRET.

-- 1) جدول أجهزة الإشعارات (السيرفر بس هو اللي بيقراه ويكتبه)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  device_label text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz
);

create index if not exists push_subscriptions_created_idx
  on public.push_subscriptions (created_at desc);

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to service_role;

-- 2) الإرسال: أي تغيير في طلبات/مدفوعات/حسابات العملاء بينده الـ edge function
create extension if not exists pg_net with schema extensions;

create or replace function public.planet_push_notify() returns trigger
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  fn_url constant text := 'https://eblppqduhyotozadgewv.supabase.co/functions/v1/push-notify';
  hook_secret constant text := '<PUSH_WEBHOOK_SECRET>';
begin
  if NEW.key is null then return NEW; end if;
  if NEW.key not in ('pm_orders', 'pm_payment_requests', 'pm_client_accounts') then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and OLD.value is not distinct from NEW.value then
    return NEW;
  end if;

  perform net.http_post(
    url := fn_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', hook_secret),
    body := jsonb_build_object(
      'key', NEW.key,
      'old', case when TG_OP = 'INSERT' then null else OLD.value end,
      'new', NEW.value
    ),
    timeout_milliseconds := 5000
  );
  return NEW;
exception when others then
  -- الإشعار ميكسرش حفظ البيانات أبداً
  raise warning 'planet_push_notify: %', sqlerrm;
  return NEW;
end;
$$;

drop trigger if exists planet_storage_push on public.planet_software_storage;
create trigger planet_storage_push
  after insert or update on public.planet_software_storage
  for each row execute function public.planet_push_notify();
