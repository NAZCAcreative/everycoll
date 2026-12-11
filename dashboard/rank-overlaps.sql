-- Find markets that could contribute another rank for a requested video.
-- The normal pinned edition reader verifies their final rankings, including
-- registrations derived from topic profiles and late 10,000-video expansions.
with runs as materialized (
  select id,country_code from everycoll.collection_runs
  where scheduled_for=$1::timestamptz and scope_key=$2::text
    and (observed_at at time zone 'Asia/Seoul')::date=$3::date and country_code<>$4::text
    and dataset='live' and platform='youtube' and source='most_popular' and access_scope='public'
    and (dashboard_allowed or not $6::boolean) and status='succeeded' and expires_at>now()
)
select array(
  select r.country_code from runs r where exists (
    select 1 from everycoll.items v where v.run_id=r.id and v.kind='video' and v.position between 1 and 1000
      and v.external_id=any($5::text[]) and coalesce(v.attributes->>'channelCountry',r.country_code)=r.country_code
  ) or (r.country_code in ('KR','US') and exists (
    select 1 from everycoll.kr_chart_videos v where v.run_id=r.id and v.video_id=any($5::text[])
      and coalesce(v.video->>'channelCountry',v.video#>>'{chartOrigin,channelCountry}',r.country_code)=r.country_code
  )) order by r.country_code
) as codes;
