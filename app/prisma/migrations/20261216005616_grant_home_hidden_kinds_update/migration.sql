-- abode_app updates users column by column (abode_app_rls); let a user save
-- their own Settings → Home feed
GRANT UPDATE (home_hidden_kinds) ON public.users TO abode_app;
