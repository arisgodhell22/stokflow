-- ============================================================================
-- StokFlow — skema sinkronisasi cloud Supabase
-- ----------------------------------------------------------------------------
-- Cara pakai:
--   1. Buat proyek baru di https://supabase.com (paket gratis cukup untuk 1 toko).
--   2. Buka menu SQL Editor → New query → tempel seluruh isi berkas ini → Run.
--   3. Salin Project URL dan kunci "anon public" dari Project Settings → API,
--      lalu masukkan di StokFlow → Pengaturan → Sinkronisasi cloud.
--
-- Aman dijalankan berulang kali (idempoten). Semua tabel menyimpan data aplikasi
-- sebagai JSONB; baris yang dihapus diberi deleted_at (tombstone) agar ikut
-- terhapus di perangkat lain. Semua akun yang terdaftar (role authenticated)
-- dalam proyek ini berbagi satu kumpulan data toko.
-- ============================================================================

-- 1) Barang, supplier, transaksi ------------------------------------------------
create table if not exists public.sf_items (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.sf_suppliers (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.sf_transactions (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

-- 2) Profil usaha (selalu satu baris, id = 1) & metadata (nomor urut barcode) ----
create table if not exists public.sf_settings (
  id integer primary key check (id = 1),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.sf_meta (
  id text primary key,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.sf_meta (id, data, updated_at)
values ('state', '{"barcodeSeq":0}'::jsonb, now())
on conflict (id) do nothing;

-- 3) Indeks unik: kode barang & barcode tidak boleh kembar di antara barang aktif -
create unique index if not exists sf_items_code_unique
  on public.sf_items (lower(data->>'code'))
  where deleted_at is null;

create unique index if not exists sf_items_barcode_unique
  on public.sf_items (lower(data->>'barcode'))
  where deleted_at is null;

-- 4) Keamanan: aktifkan RLS, hanya pengguna yang sudah masuk (authenticated)
--    yang boleh membaca/menulis. Pengunjung tanpa login (anon) ditolak total.
alter table public.sf_items enable row level security;
alter table public.sf_suppliers enable row level security;
alter table public.sf_transactions enable row level security;
alter table public.sf_settings enable row level security;
alter table public.sf_meta enable row level security;

drop policy if exists "sf_items_all_authenticated" on public.sf_items;
create policy "sf_items_all_authenticated" on public.sf_items
  for all to authenticated using (true) with check (true);

drop policy if exists "sf_suppliers_all_authenticated" on public.sf_suppliers;
create policy "sf_suppliers_all_authenticated" on public.sf_suppliers
  for all to authenticated using (true) with check (true);

drop policy if exists "sf_transactions_all_authenticated" on public.sf_transactions;
create policy "sf_transactions_all_authenticated" on public.sf_transactions
  for all to authenticated using (true) with check (true);

drop policy if exists "sf_settings_all_authenticated" on public.sf_settings;
create policy "sf_settings_all_authenticated" on public.sf_settings
  for all to authenticated using (true) with check (true);

drop policy if exists "sf_meta_all_authenticated" on public.sf_meta;
create policy "sf_meta_all_authenticated" on public.sf_meta
  for all to authenticated using (true) with check (true);

revoke all on table public.sf_items from anon, public;
revoke all on table public.sf_suppliers from anon, public;
revoke all on table public.sf_transactions from anon, public;
revoke all on table public.sf_settings from anon, public;
revoke all on table public.sf_meta from anon, public;

grant select, insert, update, delete on table public.sf_items to authenticated;
grant select, insert, update, delete on table public.sf_suppliers to authenticated;
grant select, insert, update, delete on table public.sf_transactions to authenticated;
grant select, insert, update, delete on table public.sf_settings to authenticated;
grant select, insert, update, delete on table public.sf_meta to authenticated;

-- 5) Supaya PostgREST langsung mengenali tabel/indeks baru tanpa menunggu restart.
notify pgrst, 'reload schema';
