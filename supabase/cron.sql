-- StatXD OS — scheduled jobs. Run once on the Supabase project after the
-- migrations (it needs pg_cron, which the test database doesn't have).
create extension if not exists pg_cron with schema pg_catalog;

-- The demos go back to how they started every night (4:10 AM Central)...
select cron.schedule('statxd-reset-demos', '10 10 * * *', $$select app.reset_demos(); select app.top_up_demos();$$);
-- ...and catch up to the clock every ten minutes during the day.
select cron.schedule('statxd-top-up-demos', '*/10 * * * *', $$select app.top_up_demos();$$);

-- Automatic texts: every five minutes, the site sends what's due from the
-- outbox. Replace the two placeholders first: the site's address, and the
-- sending key made on /admin (kept in Vault, not in the job's text).
create extension if not exists pg_net;
select vault.create_secret('<STATXD_CRON_KEY from /admin>', 'statxd_cron_key');
select cron.schedule('statxd-outbox', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://<your site>/api/cron/outbox',
    headers := jsonb_build_object('authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'statxd_cron_key')),
    timeout_milliseconds := 30000)
$$);

-- Each morning (6:05 AM Central): memberships that renew are billed and what's due on a card on file is
-- charged; then (6:20) insurers' payment files are fetched from the clearinghouse and posted.
select cron.schedule('statxd-autopay', '5 12 * * *', $$
  select net.http_post(
    url := 'https://<your site>/api/cron/autopay',
    headers := jsonb_build_object('authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'statxd_cron_key')),
    timeout_milliseconds := 300000)
$$);
select cron.schedule('statxd-clearinghouse', '20 12 * * *', $$
  select net.http_post(
    url := 'https://<your site>/api/cron/clearinghouse',
    headers := jsonb_build_object('authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'statxd_cron_key')),
    timeout_milliseconds := 300000)
$$);
