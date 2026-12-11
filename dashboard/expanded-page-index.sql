-- Build the compact fields directly from the stored observation. The registered
-- country test matches kr_registered_chart_videos, whose full JSON also adds
-- country evidence for the later detail lookup.
select json_build_object('runId',r.id,'outcome',w.outcome,'apiCalls',w.api_calls,
  'updatedAt',w.updated_at,'observedAt',list.observed_at,'rows',list.rows) as edition
from everycoll.collection_runs r join everycoll.kr_chart_work w on w.run_id=r.id
cross join lateral (
  select max(picked.observed_at) as observed_at, json_agg(picked.fields order by picked.views desc,picked.position) as rows
  from (
    select v.position,v.views,(v.video->>'observedAt')::timestamptz as observed_at,
      json_build_array(v.position,v.video->>'videoId',v.views::text,v.video->>'title',v.video->>'channel',v.video->>'channelId',
        v.video->>'categoryId',v.video->'tags',v.video->'topicDetails',v.video->>'duration',v.video->>'embedWidth',
        v.video->>'embedHeight',v.video->>'publishedAt',v.video#>>'{chartOrigin,type}',v.video#>>'{chartOrigin,sourceType}',
        v.video->>'formatCheckedAt',v.video->>'topicCheckedAt') as fields
    from everycoll.kr_chart_videos v
    left join everycoll.kr_chart_registrations p on p.run_id=v.run_id and p.channel_id=v.video->>'channelId'
    where v.run_id=r.id and coalesce(v.video->>'channelCountry',v.video#>>'{chartOrigin,channelCountry}',p.country_code)=r.country_code
    order by v.views desc,v.position limit 10000
  ) picked
) list
where r.scheduled_for=$1::timestamptz and r.scope_key=$2::text and r.country_code=$3::text
  and (r.observed_at at time zone 'Asia/Seoul')::date=$4::date
  and r.dataset='live' and r.platform='youtube' and r.source='most_popular' and r.access_scope='public'
  and (r.dashboard_allowed or not $5::boolean) and r.status='succeeded' and r.expires_at>now()
  and r.country_code in ('KR','US') and list.rows is not null;
