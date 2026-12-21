-- StatXD OS — scheduled jobs. Run once on the Supabase project after the
-- migrations (it needs pg_cron, which the test database doesn't have).
create extension if not exists pg_cron with schema pg_catalog;

-- The demos go back to how they started every night (4:10 AM Central)...
select cron.schedule('statxd-reset-demos', '10 10 * * *', $$select app.reset_demos(); select app.top_up_demos();$$);
-- ...and catch up to the clock every ten minutes during the day.
select cron.schedule('statxd-top-up-demos', '*/10 * * * *', $$select app.top_up_demos();$$);
