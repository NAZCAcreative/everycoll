begin;
create extension if not exists pg_cron;
-- Supabase Cron runs in UTC. 15:10 UTC is 00:10 the following day in Seoul.
select cron.schedule('everycoll-youtube-daily-review','10 15 * * *',
    $$select everycoll.review_youtube_day()$$);
commit;
