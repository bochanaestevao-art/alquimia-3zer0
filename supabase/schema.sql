create extension if not exists pgcrypto;

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_code text not null unique,
  customer_name text not null,
  customer_phone text not null,
  customer_area text not null,
  fulfilment text not null check (fulfilment in ('delivery', 'pickup')),
  payment_method text not null check (payment_method in ('mpesa', 'emola')),
  payment_contact text not null,
  payment_sms text not null,
  items jsonb not null check (
    case
      when jsonb_typeof(items) = 'array'
      then jsonb_array_length(items) > 0
      else false
    end
  ),
  subtotal numeric(12,2) not null check (subtotal >= 0),
  delivery_fee numeric(12,2) not null check (delivery_fee >= 0),
  total numeric(12,2) not null check (total > 0),
  order_status text not null default 'PENDING',
  payment_status text not null default 'PENDING',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists orders_created_at_idx
  on public.orders (created_at desc);

create index if not exists orders_status_idx
  on public.orders (order_status, payment_status);

alter table public.orders enable row level security;

revoke all on public.orders from anon, authenticated;
grant all on public.orders to service_role;
