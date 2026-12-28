-- =============================================================================
-- 3D Total Coordination MVP - Auth Trigger, Explicit Grants & RLS Hardening
-- File: supabase/migrations/002_auth_rls_hardening.sql
--
-- Aligns with Supabase security checklist:
--   1. Pin search_path = '' on trigger functions (fixes function_search_path_mutable)
--   2. Auto-create public.profiles row on auth.users signup via locked trigger function
--   3. Explicit Data API grants (anon read-only catalog, authenticated scoped CRUD)
--   4. Wrap auth.uid() with (select auth.uid()) in RLS policies for InitPlan efficiency
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Harden updated_at trigger function search_path
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Auto-provision profiles row on auth.users insert (non-callable via API)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    left(
      COALESCE(
        NULLIF(trim(NEW.raw_user_meta_data->>'display_name'), ''),
        split_part(COALESCE(NEW.email, ''), '@', 1)
      ),
      80
    )
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- -----------------------------------------------------------------------------
-- 3. Explicit Data API grants (paired with RLS on all tables)
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON TABLE public.profiles, public.avatar_jobs, public.saved_outfits FROM anon;
GRANT SELECT ON TABLE public.catalog_items TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.avatar_jobs, public.saved_outfits TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. RLS policies using (select auth.uid()) InitPlan optimization
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_select_own" ON public.profiles;
CREATE POLICY "profiles_select_own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = id);

DROP POLICY IF EXISTS "profiles_insert_own" ON public.profiles;
CREATE POLICY "profiles_insert_own"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = id);

DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = id)
  WITH CHECK ((select auth.uid()) = id);

DROP POLICY IF EXISTS "avatar_jobs_select_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_select_own"
  ON public.avatar_jobs FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "avatar_jobs_insert_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_insert_own"
  ON public.avatar_jobs FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "avatar_jobs_update_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_update_own"
  ON public.avatar_jobs FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "avatar_jobs_delete_own" ON public.avatar_jobs;
CREATE POLICY "avatar_jobs_delete_own"
  ON public.avatar_jobs FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "saved_outfits_select_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_select_own"
  ON public.saved_outfits FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "saved_outfits_insert_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_insert_own"
  ON public.saved_outfits FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "saved_outfits_update_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_update_own"
  ON public.saved_outfits FOR UPDATE
  TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "saved_outfits_delete_own" ON public.saved_outfits;
CREATE POLICY "saved_outfits_delete_own"
  ON public.saved_outfits FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "avatar_uploads_select_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_select_own_folder"
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );

DROP POLICY IF EXISTS "avatar_uploads_insert_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_insert_own_folder"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );

DROP POLICY IF EXISTS "avatar_uploads_update_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_update_own_folder"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );

DROP POLICY IF EXISTS "avatar_uploads_delete_own_folder" ON storage.objects;
CREATE POLICY "avatar_uploads_delete_own_folder"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatar-uploads'
    AND (storage.foldername(name))[1] = (select auth.uid())::text
  );
