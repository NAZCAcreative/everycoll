begin;
-- Use the rule version of the entire collection, including editions with no
-- preview video. Old materialized editions keep their original contents.
create or replace view everycoll.briefing_cards with (security_invoker=true) as
select r.country_code,r.scope_key,r.scheduled_for,(r.observed_at at time zone 'Asia/Seoul')::date as issue_day,
  r.observed_at,r.expires_at,r.dashboard_allowed,e.preview || jsonb_build_object(
    'code',r.country_code,'topic',r.scope_key,'archiveDate',(r.observed_at at time zone 'Asia/Seoul')::date,
    'observedAt',r.observed_at,'scheduledFor',r.scheduled_for,'validUntil',r.expires_at,'status','succeeded',
    'categoryEvidenceVersion',r.parameters->'categoryEvidenceVersion',
    'videoCount',e.video_count,'keywordCount',e.keyword_count) as card
from everycoll.briefing_editions e join everycoll.collection_runs r on r.id=e.run_id
where r.status='succeeded' and r.expires_at>now() and r.dataset='live' and r.access_scope='public'
  and r.platform='youtube' and r.source='category_top';
commit;
