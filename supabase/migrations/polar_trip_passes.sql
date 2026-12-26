-- BA FairPrice: preparar trip_passes para pedidos de Polar.
-- Solo agrega columnas e índices. No borra nada ni toca filas existentes.
alter table public.trip_passes add column if not exists polar_order_id text;
alter table public.trip_passes add column if not exists polar_customer_id text;
alter table public.trip_passes add column if not exists polar_checkout_id text;
alter table public.trip_passes alter column lemon_order_id drop not null;
create unique index if not exists trip_passes_polar_order_id_key on public.trip_passes (polar_order_id);
create unique index if not exists trip_passes_polar_checkout_id_key on public.trip_passes (polar_checkout_id);
create index if not exists trip_passes_email_lower_idx on public.trip_passes (lower(email));
