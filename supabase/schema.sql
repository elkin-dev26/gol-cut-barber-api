create table if not exists public.tenants (
  id text primary key,
  public_code text not null unique,
  name text not null,
  entity_type text not null default 'shop' check (entity_type in ('shop', 'independent')),
  license_status text not null default 'active' check (license_status in ('active', 'paused')),
  developer_blocked boolean not null default false,
  booking_blackouts jsonb not null default '[]'::jsonb,
  app_settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_settings (
  id text primary key default 'global' check (id = 'global'),
  platform_name text not null default 'GOL CUT BARBER',
  support_whatsapp text not null default '573001234567',
  renewal_message text not null default 'Hola, deseo solicitar soporte y activar mi cuenta.',
  updated_at timestamptz not null default now()
);

create table if not exists public.saas_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  target_role text not null check (target_role in ('barbershop', 'independent')),
  duration_days integer not null check (duration_days > 0),
  max_barbers integer not null check (max_barbers > 0),
  price_cop numeric(12, 2) not null default 0 check (price_cop >= 0),
  components jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.saas_plans
  add column if not exists components jsonb not null default '{}'::jsonb;

insert into public.platform_settings (id)
values ('global')
on conflict (id) do nothing;

create table if not exists public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('developer', 'admin', 'barber', 'independent')),
  display_name text not null,
  username text unique,
  tenant_id text references public.tenants(id) on delete cascade,
  entity_id text,
  disabled_at timestamptz,
  barber_self_management boolean not null default false,
  created_at timestamptz not null default now(),
  constraint user_profile_scope check (
    (role = 'developer' and tenant_id is null and entity_id is null)
    or (role = 'admin' and tenant_id is not null and entity_id = tenant_id)
    or (role = 'barber' and tenant_id is not null and entity_id is not null)
    or (role = 'independent' and tenant_id is not null and entity_id = tenant_id)
  )
);

create table if not exists public.booking_entities (
  id text primary key,
  tenant_id text not null references public.tenants(id) on delete cascade,
  entity_type text not null check (entity_type in ('barber', 'independent')),
  name text not null,
  user_id uuid unique references auth.users(id) on delete set null,
  active boolean not null default true,
  access_blocked boolean not null default false,
  billing_cycle_days integer not null default 30 check (billing_cycle_days in (8, 15, 30)),
  billing_cycle_started_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_profiles
  add column if not exists disabled_at timestamptz,
  add column if not exists barber_self_management boolean not null default false,
  add column if not exists password_changed_at timestamptz,
  add column if not exists last_active_at timestamptz;

create table if not exists public.appointments (
  id text primary key,
  tenant_id text not null references public.tenants(id),
  booking_entity_id text not null references public.booking_entities(id),
  customer_name text not null,
  service_name text not null,
  appointment_date date not null,
  appointment_time text not null,
  price numeric(12, 2) not null default 0,
  status text not null default 'confirmed' check (status in ('confirmed', 'completed', 'cancelled')),
  cancellation_reason text,
  created_at timestamptz not null default now()
);

alter table public.appointments
  add column if not exists cancellation_reason text;

alter table public.tenants
  add column if not exists booking_blackouts jsonb not null default '[]'::jsonb,
  add column if not exists app_settings jsonb not null default '{}'::jsonb;

alter table public.booking_entities
  add column if not exists access_blocked boolean not null default false,
  add column if not exists billing_cycle_days integer not null default 30,
  add column if not exists billing_cycle_started_at timestamptz not null default now(),
  add column if not exists expires_at timestamptz,
  add column if not exists is_indefinite boolean not null default false,
  add column if not exists password_changed_at timestamptz,
  add column if not exists last_active_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'booking_entities_billing_cycle_days_check'
      and conrelid = 'public.booking_entities'::regclass
  ) then
    alter table public.booking_entities
      add constraint booking_entities_billing_cycle_days_check
      check (billing_cycle_days in (8, 15, 30));
  end if;
end;
$$;

create index if not exists appointments_tenant_date_idx
  on public.appointments (tenant_id, appointment_date);

create table if not exists public.booking_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  request_count integer not null default 0
);

create or replace function public.current_staff_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from public.user_profiles where id = auth.uid() and disabled_at is null
$$;

create or replace function public.current_user_tenant_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select tenant_id from public.user_profiles where id = auth.uid() and disabled_at is null
$$;

create or replace function public.is_tenant_admin(target_tenant_id text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_profiles
    where id = auth.uid()
      and disabled_at is null
      and role in ('admin', 'developer')
      and (role = 'developer' or tenant_id = target_tenant_id)
  )
$$;

create or replace function public.set_barber_self_management_for_tenant(
  target_profile_id uuid,
  new_enabled boolean
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  current_tenant text;
begin
  if public.current_staff_role() is distinct from 'admin' then
    raise exception 'Solo el administrador de la sede puede cambiar este permiso.';
  end if;

  if new_enabled is null then
    raise exception 'El estado del permiso debe ser verdadero o falso.';
  end if;

  current_tenant := public.current_user_tenant_id();
  if current_tenant is null or not exists (
    select 1
    from public.tenants
    where id = current_tenant
      and app_settings->>'barberSelfManagementEnabled' = 'true'
  ) then
    raise exception 'El desarrollador no habilitó el permiso para esta sede.';
  end if;

  update public.user_profiles
  set barber_self_management = new_enabled
  where id = target_profile_id
    and tenant_id = current_tenant
    and role = 'barber';

  if not found then
    raise exception 'No se encontró el perfil de barbero en esta sede.';
  end if;

  return true;
end;
$$;

create or replace function public.consume_booking_rate_limit(
  rate_key_hash text,
  max_requests integer,
  window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  current_count integer;
begin
  insert into public.booking_rate_limits (key_hash, window_started_at, request_count)
  values (rate_key_hash, now(), 1)
  on conflict (key_hash) do update
  set
    window_started_at = case
      when public.booking_rate_limits.window_started_at <= now() - make_interval(secs => window_seconds) then now()
      else public.booking_rate_limits.window_started_at
    end,
    request_count = case
      when public.booking_rate_limits.window_started_at <= now() - make_interval(secs => window_seconds) then 1
      else public.booking_rate_limits.request_count + 1
    end
  returning request_count into current_count;

  return current_count <= max_requests;
end;
$$;

create or replace function public.update_tenant_app_settings(
  target_tenant_id text,
  settings_patch jsonb
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  update public.tenants
  set app_settings = app_settings || (settings_patch - 'independentServices') ||
    case
      when settings_patch ? 'independentServices' then jsonb_build_object(
        'independentServices',
        coalesce(app_settings->'independentServices', '{}'::jsonb)
          || settings_patch->'independentServices'
      )
      else '{}'::jsonb
    end ||
    case
      when settings_patch ? 'independentLogos' then jsonb_build_object(
        'independentLogos',
        coalesce(app_settings->'independentLogos', '{}'::jsonb)
          || settings_patch->'independentLogos'
      )
      else '{}'::jsonb
    end ||
    case
      when settings_patch ? 'independentSupplies' then jsonb_build_object(
        'independentSupplies',
        coalesce(app_settings->'independentSupplies', '{}'::jsonb)
          || settings_patch->'independentSupplies'
      )
      else '{}'::jsonb
    end ||
    case
      when settings_patch ? 'profilePhotos' then jsonb_build_object(
        'profilePhotos',
        coalesce(app_settings->'profilePhotos', '{}'::jsonb)
          || settings_patch->'profilePhotos'
      )
      else '{}'::jsonb
    end
  where id = target_tenant_id
  returning app_settings
$$;

revoke all on function public.consume_booking_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_booking_rate_limit(text, integer, integer) to service_role;
revoke all on function public.update_tenant_app_settings(text, jsonb) from public, anon, authenticated;
grant execute on function public.update_tenant_app_settings(text, jsonb) to service_role;
revoke all on function public.set_barber_self_management_for_tenant(uuid, boolean) from public, anon;
grant execute on function public.set_barber_self_management_for_tenant(uuid, boolean) to authenticated;

alter table public.tenants enable row level security;
alter table public.platform_settings enable row level security;
alter table public.user_profiles enable row level security;
alter table public.booking_entities enable row level security;
alter table public.appointments enable row level security;
alter table public.booking_rate_limits enable row level security;
alter table public.saas_plans enable row level security;
grant select, insert, update, delete on public.saas_plans to authenticated;

drop policy if exists "Developers manage SaaS plans" on public.saas_plans;
create policy "Developers manage SaaS plans"
  on public.saas_plans for all to authenticated
  using (public.current_staff_role() = 'developer')
  with check (public.current_staff_role() = 'developer');

drop policy if exists "Public can read active tenants" on public.tenants;
create policy "Public can read active tenants"
  on public.tenants for select to anon, authenticated
  using (license_status = 'active' and not developer_blocked);

drop policy if exists "Public can read platform settings" on public.platform_settings;
create policy "Public can read platform settings"
  on public.platform_settings for select to anon, authenticated
  using (id = 'global');

drop policy if exists "Developers manage platform settings" on public.platform_settings;
create policy "Developers manage platform settings"
  on public.platform_settings for all to authenticated
  using (public.current_staff_role() = 'developer')
  with check (public.current_staff_role() = 'developer');

drop policy if exists "Staff can read their tenant" on public.tenants;
create policy "Staff can read their tenant"
  on public.tenants for select to authenticated
  using (
    public.current_staff_role() = 'developer'
    or id = public.current_user_tenant_id()
  );

drop policy if exists "Developers manage tenants" on public.tenants;
create policy "Developers manage tenants"
  on public.tenants for all to authenticated
  using (public.current_staff_role() = 'developer')
  with check (public.current_staff_role() = 'developer');

drop policy if exists "Staff can read permitted profiles" on public.user_profiles;
create policy "Staff can read permitted profiles"
  on public.user_profiles for select to authenticated
  using (
    id = auth.uid()
    or public.current_staff_role() = 'developer'
    or (public.current_staff_role() = 'admin' and tenant_id = public.current_user_tenant_id())
  );

drop policy if exists "Developers manage user profiles" on public.user_profiles;
create policy "Developers manage user profiles"
  on public.user_profiles for all to authenticated
  using (public.current_staff_role() = 'developer')
  with check (public.current_staff_role() = 'developer');

drop policy if exists "Staff can read permitted booking entities" on public.booking_entities;
create policy "Staff can read permitted booking entities"
  on public.booking_entities for select to authenticated
  using (
    public.current_staff_role() = 'developer'
    or (
      public.current_staff_role() is not null
      and
      (user_id = auth.uid() or public.is_tenant_admin(tenant_id))
      and exists (
        select 1 from public.tenants
        where id = tenant_id
          and license_status = 'active'
          and not developer_blocked
      )
    )
  );

drop policy if exists "Staff can update permitted booking contacts" on public.booking_entities;
create policy "Staff can update permitted booking contacts"
  on public.booking_entities for update to authenticated
  using (
    public.current_staff_role() = 'developer'
    or (
      public.current_staff_role() is not null
      and
      (user_id = auth.uid() or public.is_tenant_admin(tenant_id))
      and exists (
        select 1 from public.tenants
        where id = tenant_id
          and license_status = 'active'
          and not developer_blocked
      )
    )
  )
  with check (
    public.current_staff_role() = 'developer'
    or (
      public.current_staff_role() is not null
      and
      (user_id = auth.uid() or public.is_tenant_admin(tenant_id))
      and exists (
        select 1 from public.tenants
        where id = tenant_id
          and license_status = 'active'
          and not developer_blocked
      )
    )
  );

drop policy if exists "Staff can read permitted appointments" on public.appointments;
create policy "Staff can read permitted appointments"
  on public.appointments for select to authenticated
  using (
    public.current_staff_role() = 'developer'
    or (
      public.current_staff_role() is not null
      and
      exists (
        select 1 from public.user_profiles
        where id = auth.uid() and entity_id = booking_entity_id
      )
      or public.is_tenant_admin(tenant_id)
    ) and exists (
      select 1 from public.tenants
      where id = tenant_id
        and license_status = 'active'
        and not developer_blocked
    ) and exists (
      select 1 from public.booking_entities
      where id = booking_entity_id
        and not access_blocked
        and billing_cycle_started_at + make_interval(days => billing_cycle_days) > now()
    )
  );

revoke all on public.booking_rate_limits from anon, authenticated;
grant select on public.tenants to anon, authenticated;
grant select on public.platform_settings to anon, authenticated;
grant select on public.user_profiles, public.booking_entities, public.appointments to authenticated;
grant all on public.tenants, public.user_profiles, public.booking_entities, public.appointments,
  public.booking_rate_limits, public.platform_settings to service_role;
