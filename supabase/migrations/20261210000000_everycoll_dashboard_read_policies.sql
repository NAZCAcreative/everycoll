begin;
set local lock_timeout = '3s';

-- Reuse the visible parent IDs across the rows in a 10,000-video expansion.
-- The run and work tables continue to apply the calling role's own policies.
alter policy kr_chart_work_access on everycoll.kr_chart_work using (
  run_id in (select r.id from everycoll.collection_runs r where r.dataset='live'
    and r.platform='youtube' and r.source='most_popular' and r.scope_key='chart:categories1000'
    and r.access_scope='public' and r.country_code in ('KR','US')
    and r.status='succeeded' and r.expires_at>now())
);
alter policy kr_chart_video_access on everycoll.kr_chart_videos using (
  run_id in (select w.run_id from everycoll.kr_chart_work w)
);
alter policy kr_chart_registration_access on everycoll.kr_chart_registrations using (
  run_id in (select w.run_id from everycoll.kr_chart_work w)
);
commit;
