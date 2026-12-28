-- =============================================================================
-- 3D Total Coordination MVP - Initial Supabase Schema & RLS Migration
-- File: supabase/migrations/001_initial_schema.sql
--
-- Includes:
--   1. Core tables: profiles, avatar_jobs, catalog_items, saved_outfits
--   2. Constraints, indexes, and updated_at auto-update triggers
--   3. Row Level Security (RLS) policies on all 4 tables
--   4. Private Storage bucket 'avatar-uploads' + per-user folder RLS policies
--   5. Seed data for all 11 standard items from shared/contracts/catalog_types.ts
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- Shared trigger function: updated_at auto-refresh
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. profiles (1:1 with auth.users)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT '' CHECK (char_length(display_name) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

-- -----------------------------------------------------------------------------
-- 2. avatar_jobs (Async 3D avatar reconstruction jobs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.avatar_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  progress integer NOT NULL DEFAULT 0
    CHECK (progress >= 0 AND progress <= 100),
  inference_mode text
    CHECK (inference_mode IS NULL OR inference_mode IN ('cuda', 'cpu', 'mock')),
  source_image_path text
    CHECK (source_image_path IS NULL OR char_length(source_image_path) <= 512),
  measurements_json jsonb NOT NULL,
  result_json jsonb,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_avatar_jobs_user_created
  ON public.avatar_jobs (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_avatar_jobs_status
  ON public.avatar_jobs (status);

DROP TRIGGER IF EXISTS trg_avatar_jobs_updated_at ON public.avatar_jobs;
CREATE TRIGGER trg_avatar_jobs_updated_at
  BEFORE UPDATE ON public.avatar_jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

-- -----------------------------------------------------------------------------
-- 3. catalog_items (Standard 5-category 3D asset catalog)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.catalog_items (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9_]+$'),
  category text NOT NULL
    CHECK (category IN ('hair', 'top', 'bottom', 'shoes', 'accessory')),
  slot text
    CHECK (slot IS NULL OR slot IN ('earring', 'necklace', 'glasses', 'hat', 'bag')),
  name text NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(name) <= 100),
  glb_url text NOT NULL,
  thumbnail_url text NOT NULL,
  default_color_hex text NOT NULL CHECK (default_color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  default_roughness numeric(3, 2) NOT NULL DEFAULT 0.50
    CHECK (default_roughness >= 0.00 AND default_roughness <= 1.00),
  default_metalness numeric(3, 2) NOT NULL DEFAULT 0.00
    CHECK (default_metalness >= 0.00 AND default_metalness <= 1.00),
  supports_morphs boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_catalog_slot_matches_category CHECK (
    (category = 'accessory' AND slot IS NOT NULL)
    OR (category <> 'accessory' AND slot IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_catalog_items_category
  ON public.catalog_items (category);

DROP TRIGGER IF EXISTS trg_catalog_items_updated_at ON public.catalog_items;
CREATE TRIGGER trg_catalog_items_updated_at
  BEFORE UPDATE ON public.catalog_items
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

-- -----------------------------------------------------------------------------
-- 4. saved_outfits (User-saved coordination presets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.saved_outfits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  avatar_job_id uuid REFERENCES public.avatar_jobs (id) ON DELETE SET NULL,
  name text NOT NULL CHECK (char_length(trim(name)) > 0 AND char_length(name) <= 120),
  state_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_saved_outfits_user_updated
  ON public.saved_outfits (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_saved_outfits_avatar_job
  ON public.saved_outfits (avatar_job_id);

DROP TRIGGER IF EXISTS trg_saved_outfits_updated_at ON public.saved_outfits;
CREATE TRIGGER trg_saved_outfits_updated_at
  BEFORE UPDATE ON public.saved_outfits
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_updated_at();

-- =============================================================================
-- Row Level Security (RLS)
-- =============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.avatar_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_outfits ENABLE ROW LEVEL SECURITY;

-- profiles: owner-only SELECT / INSERT / UPDATE
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- avatar_jobs: owner-only CRUD
DROP POLICY IF EXISTS "avatar_jobs_select_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_select_own"
  ON public.avatar_jobs FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "avatar_jobs_insert_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_insert_own"
  ON public.avatar_jobs FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "avatar_jobs_update_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_update_own"
  ON public.avatar_jobs FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "avatar_jobs_delete_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_delete_own"
  ON public.avatar_jobs FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- catalog_items: read-only for authenticated & anon (prototype preview); writes reserved for service_role
REVOKE INSERT, UPDATE, DELETE ON public.catalog_items FROM anon, authenticated;

DROP POLICY IF EXISTS "catalog_items_select_public_preview" ON public.catalog_items;
CREATE POLICY "catalog_items_select_public_preview"
  ON public.catalog_items FOR SELECT
  TO authenticated, anon
  USING (true);

DROP POLICY IF EXISTS "catalog_items_service_role_all" ON public.catalog_items;
CREATE POLICY "catalog_items_service_role_all"
  ON public.catalog_items FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- saved_outfits: owner-only CRUD
DROP POLICY IF EXISTS "saved_outfits_select_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_select_own"
  ON public.saved_outfits FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "saved_outfits_insert_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_insert_own"
  ON public.saved_outfits FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "saved_outfits_update_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_update_own"
  ON public.saved_outfits FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "saved_outfits_delete_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_delete_own"
  ON public.saved_outfits FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- =============================================================================
-- Private Storage Bucket: avatar-uploads (per-user folder isolation)
-- Access must be granted only via short-lived Signed URLs (<= 900s).
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatar-uploads',
  'avatar-uploads',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "avatar_uploads_select_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_select_own_folder"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatar_uploads_insert_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_insert_own_folder"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatar_uploads_update_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_update_own_folder"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "avatar_uploads_delete_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_delete_own_folder"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- =============================================================================
-- Seed Data: 11 standard items from shared/contracts/catalog_types.ts
-- =============================================================================

INSERT INTO public.catalog_items (
  id,
  category,
  slot,
  name,
  glb_url,
  thumbnail_url,
  default_color_hex,
  default_roughness,
  default_metalness,
  supports_morphs
)
VALUES
  (
    'hair_bob_01',
    'hair',
    NULL,
    '클래식 보브컷',
    '/assets/hair_bob_01.glb',
    '/assets/thumbnails/hair_bob_01.svg',
    '#2C1E1A',
    0.45,
    0.05,
    false
  ),
  (
    'hair_long_01',
    'hair',
    NULL,
    '롱 웨이브 헤어',
    '/assets/hair_long_01.glb',
    '/assets/thumbnails/hair_long_01.svg',
    '#3B2820',
    0.42,
    0.05,
    false
  ),
  (
    'top_blazer_01',
    'top',
    NULL,
    '테일러드 블레이저',
    '/assets/top_blazer_01.glb',
    '/assets/thumbnails/top_blazer_01.svg',
    '#1F2937',
    0.75,
    0.04,
    true
  ),
  (
    'top_knit_01',
    'top',
    NULL,
    '크루넥 니트 탑',
    '/assets/top_knit_01.glb',
    '/assets/thumbnails/top_knit_01.svg',
    '#D6C7B2',
    0.88,
    0.00,
    true
  ),
  (
    'bottom_slacks_01',
    'bottom',
    NULL,
    '와이드 슬랙스',
    '/assets/bottom_slacks_01.glb',
    '/assets/thumbnails/bottom_slacks_01.svg',
    '#374151',
    0.80,
    0.02,
    true
  ),
  (
    'bottom_skirt_01',
    'bottom',
    NULL,
    '미디 플리츠 스커트',
    '/assets/bottom_skirt_01.glb',
    '/assets/thumbnails/bottom_skirt_01.svg',
    '#5B4E47',
    0.78,
    0.02,
    true
  ),
  (
    'shoes_loafer_01',
    'shoes',
    NULL,
    '클래식 페니 로퍼',
    '/assets/shoes_loafer_01.glb',
    '/assets/thumbnails/shoes_loafer_01.svg',
    '#111827',
    0.35,
    0.08,
    false
  ),
  (
    'shoes_sneaker_01',
    'shoes',
    NULL,
    '미니멀 코트 스니커즈',
    '/assets/shoes_sneaker_01.glb',
    '/assets/thumbnails/shoes_sneaker_01.svg',
    '#E5E7EB',
    0.58,
    0.02,
    false
  ),
  (
    'acc_stud_01',
    'accessory',
    'earring',
    '골드 스터드 이어링',
    '/assets/acc_stud_01.glb',
    '/assets/thumbnails/acc_stud_01.svg',
    '#D4AF37',
    0.22,
    0.90,
    false
  ),
  (
    'acc_necklace_01',
    'accessory',
    'necklace',
    '슬림 펜던트 네크리스',
    '/assets/acc_necklace_01.glb',
    '/assets/thumbnails/acc_necklace_01.svg',
    '#D4AF37',
    0.20,
    0.92,
    false
  ),
  (
    'acc_glasses_01',
    'accessory',
    'glasses',
    '라운드 메탈 아이웨어',
    '/assets/acc_glasses_01.glb',
    '/assets/thumbnails/acc_glasses_01.svg',
    '#333333',
    0.25,
    0.85,
    false
  )
ON CONFLICT (id) DO NOTHING;
