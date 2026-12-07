-- Apply once after the Supabase migrations, then set the login password via
-- psql's \password everycoll_dashboard command.
begin;
create role everycoll_dashboard login nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
alter role everycoll_dashboard set statement_timeout = '45s';
grant usage on schema everycoll to everycoll_dashboard;
grant select on everycoll.collection_runs, everycoll.api_responses, everycoll.items, everycoll.metrics,
  everycoll.youtube_keywords, everycoll.kr_chart_work, everycoll.kr_chart_videos,
  everycoll.kr_chart_registrations, everycoll.kr_registered_chart_videos, everycoll.youtube_daily_reviews
  to everycoll_dashboard;

create policy dashboard_runs on everycoll.collection_runs for select to everycoll_dashboard using (
  dataset='live' and access_scope='public' and dashboard_allowed and status='succeeded'
  and platform='youtube' and source in ('most_popular','category_top') and expires_at>now()
);
do $$
declare child text;
begin
  foreach child in array array['api_responses','items','metrics','youtube_keywords'] loop
    execute format('create policy dashboard_read on everycoll.%I for select to everycoll_dashboard
      using (exists (select 1 from everycoll.collection_runs r where r.id=run_id))', child);
  end loop;
end $$;
-- Expanded chart tables already check the visible parent run through RLS.
create policy dashboard_reviews on everycoll.youtube_daily_reviews for select to everycoll_dashboard using (true);
grant execute on function everycoll.discovery_dashboard(date),
  everycoll.automatic_briefing(text,text,jsonb), everycoll.account_access(text,text,jsonb),
  everycoll.admin_access(text,text,jsonb), everycoll.collection_access(text,text,jsonb)
  to everycoll_dashboard;
commit;
