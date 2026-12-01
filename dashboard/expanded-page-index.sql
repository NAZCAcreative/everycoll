-- Only the fields used for ordering, filtering and classifying the list. The
-- selected page reads its complete observations through kr-chart-page.sql.
select json_build_object('runId',r.id,'outcome',w.outcome,'apiCalls',w.api_calls,
  'updatedAt',w.updated_at,'observedAt',list.observed_at,'rows',list.rows) as edition
from everycoll.collection_runs r join everycoll.kr_chart_work w on w.run_id=r.id
cross join lateral (
  with picked as materialized (
    select v.position,v.views,v.video from everycoll.kr_registered_chart_videos v
    where v.run_id=r.id order by v.views desc,v.position limit 10000
  )
  select max((video->>'observedAt')::timestamptz) as observed_at,
    json_agg(json_build_array(position,video->>'videoId',views::text,video->>'title',video->>'channel',video->>'channelId',
      video->>'categoryId',video->'tags',video->'topicDetails',video->>'duration',video->'embedWidth',video->'embedHeight',
      video->>'publishedAt',video#>>'{chartOrigin,type}',video#>>'{chartOrigin,sourceType}',video->>'formatCheckedAt',video->>'topicCheckedAt')
      order by views desc,position) as rows from picked
) list
where r.scheduled_for=$1::timestamptz and r.scope_key=$2::text and r.country_code=$3::text
  and (r.observed_at at time zone 'Asia/Seoul')::date=$4::date
  and r.dataset='live' and r.platform='youtube' and r.source='most_popular' and r.access_scope='public'
  and r.dashboard_allowed and r.status='succeeded' and r.expires_at>now()
  and r.country_code in ('KR','US') and list.rows is not null;
