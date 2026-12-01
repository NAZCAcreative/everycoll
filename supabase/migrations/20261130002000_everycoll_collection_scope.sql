begin;
alter table everycoll.youtube_daily_reviews
    add column if not exists reviewed_topics integer,
    add column if not exists qualified_topics integer,
    add column if not exists local_travel_videos integer,
    add column if not exists local_travel_channels integer,
    add column if not exists comparable_travel_videos integer;

-- Review a complete Seoul calendar day, including markets with no observations.
-- Only aggregate counts survive expiration of the individual observations.
create or replace function everycoll.review_youtube_day() returns void
language sql security invoker set search_path = '' as $$
    with day as (
        select (now() at time zone 'Asia/Seoul')::date - 1 as d
    ), bounds as (
        select d, d::timestamp at time zone 'Asia/Seoul' as start_at,
            (d+1)::timestamp at time zone 'Asia/Seoul' as end_at from day
    ), markets(code) as (
        values ('KR'),('TH'),('VN'),('US'),('PH'),('JP'),('LK'),('RU'),('IN'),('ID')
    ), runs as materialized (
        select r.id,r.country_code,r.source,r.scope_key,r.status,r.parameters,r.observed_at,r.scheduled_for
        from everycoll.collection_runs r join markets on code=r.country_code cross join bounds
        where r.dataset='live' and r.platform='youtube' and r.access_scope='public'
          and r.source in ('most_popular','category_top')
          and coalesce(r.observed_at,r.scheduled_for)>=start_at and coalesce(r.observed_at,r.scheduled_for)<end_at
    ), progress as (
        select country_code, bool_or(source='most_popular' and status='succeeded') as country_chart,
            count(distinct scope_key) filter (where source='category_top' and status='succeeded') as topic_count,
            count(*) filter (where status<>'succeeded' or parameters->>'channelSearchUnavailable'='true') as incomplete_runs
        from runs group by country_code
    ), latest_topics as (
        select distinct on (r.country_code,r.scope_key) r.* from runs r where source='category_top'
        order by r.country_code,r.scope_key,r.scheduled_for desc,r.observed_at desc nulls last
    ), samples as (
        select country_code,
          count(*) filter (where parameters#>>'{topicSample,version}'='1') as reviewed,
          count(*) filter (where parameters#>>'{topicSample,state}'='qualified') as qualified,
          max((parameters#>>'{topicSample,eligibleVideos}')::integer) filter (where scope_key='travel' and parameters#>>'{topicSample,state}'<>'outside_focus') as local_videos,
          max((parameters#>>'{topicSample,eligibleChannels}')::integer) filter (where scope_key='travel' and parameters#>>'{topicSample,state}'<>'outside_focus') as local_channels
        from latest_topics group by country_code
    ), travel_observations as (
        select r.country_code,i.external_id,coalesce((i.attributes->>'statisticsObservedAt')::timestamptz,r.observed_at) as measured
        from latest_topics r join everycoll.items i on i.run_id=r.id and i.kind='video'
          join everycoll.metrics m on m.run_id=i.run_id and m.item_key=i.item_key and m.metric_name='statistics.viewCount'
            and m.metric_scope='object_total' and m.period='lifetime' and m.value>=0
        where r.status='succeeded' and r.scope_key='travel' and r.parameters#>>'{topicSample,version}'='1'
          and i.attributes#>>'{chartOrigin,channelCountry}'=r.country_code
    ), comparable as (
        select t.country_code,count(distinct t.external_id) as n from travel_observations t cross join bounds b
        where t.measured>=b.start_at and t.measured<b.end_at and exists (
            select 1 from everycoll.items i join everycoll.collection_runs r on r.id=i.run_id
              join everycoll.metrics m on m.run_id=i.run_id and m.item_key=i.item_key
            where i.kind='video' and i.external_id=t.external_id and r.country_code=t.country_code
              and r.platform='youtube' and r.source in ('most_popular','category_top') and r.dataset='live'
              and r.status='succeeded' and r.access_scope='public' and r.parameters->>'regionCode'=t.country_code
              and m.metric_name='statistics.viewCount' and m.metric_scope='object_total' and m.period='lifetime' and m.value>=0
              and coalesce((i.attributes->>'statisticsObservedAt')::timestamptz,r.observed_at)>=b.start_at-interval '1 day'
              and coalesce((i.attributes->>'statisticsObservedAt')::timestamptz,r.observed_at)<b.start_at
              and t.measured-coalesce((i.attributes->>'statisticsObservedAt')::timestamptz,r.observed_at)
                between interval '12 hours' and interval '36 hours')
        group by t.country_code
    ), video_records as (
        select r.country_code,r.source,r.scope_key,i.external_id,i.author_external_id,
            r.parameters->>'regionCode'=r.country_code
            and coalesce(i.attributes#>>'{chartOrigin,country}',r.country_code)=r.country_code
            and case
                when r.source='most_popular' then r.parameters->>'chart'='mostPopular' and
                    coalesce(i.attributes#>>'{chartOrigin,type}','country') in ('country','category')
                when i.attributes#>>'{chartOrigin,type}'='category' then r.parameters->>'videoCategoryId' ~ '^[0-9]+$'
                when i.attributes#>>'{chartOrigin,type}'='regional' then
                    i.attributes#>>'{chartOrigin,country}'=r.country_code and i.attributes#>>'{chartOrigin,basis}'<>''
                when i.attributes#>>'{chartOrigin,type}' in ('channelSearch','channelFeed') then
                    i.attributes#>>'{chartOrigin,country}'=r.country_code and i.attributes#>>'{chartOrigin,channelCountry}'=r.country_code
                    and i.attributes#>>'{chartOrigin,basis}'<>''
                else false end as has_market_evidence
        from runs r join everycoll.items i on i.run_id=r.id and i.kind='video'
        where r.status='succeeded' and i.external_id ~ '^[a-zA-Z0-9_-]{11}$'
          and i.attributes#>>'{status,privacyStatus}'='public'
          and (i.attributes#>'{contentDetails,regionRestriction,allowed}' is null or
               (i.attributes#>'{contentDetails,regionRestriction,allowed}') ? r.country_code)
          and not coalesce((i.attributes#>'{contentDetails,regionRestriction,blocked}') ? r.country_code,false)
    ), totals as (
        select country_code,count(*) as video_rows,count(distinct external_id) as unique_videos,
            count(distinct author_external_id) as unique_channels,
            count(distinct external_id) filter (where has_market_evidence) as verified_videos,
            count(distinct external_id) filter (where has_market_evidence and source='category_top' and scope_key='travel') as travel_videos,
            count(distinct author_external_id) filter (where has_market_evidence and source='category_top' and scope_key='travel') as travel_channels
        from video_records group by country_code
    )
    insert into everycoll.youtube_daily_reviews
        (review_day,country_code,target,video_rows,unique_videos,unique_channels,country_chart,topic_count,incomplete_runs,reviewed_at,
         verified_videos,travel_videos,travel_channels,reviewed_topics,qualified_topics,local_travel_videos,local_travel_channels,comparable_travel_videos)
    select d,code,1000,coalesce(video_rows,0),coalesce(unique_videos,0),coalesce(unique_channels,0),
        coalesce(country_chart,false),coalesce(topic_count,0),coalesce(incomplete_runs,0),now(),
        coalesce(verified_videos,0),coalesce(travel_videos,0),coalesce(travel_channels,0),
        coalesce(samples.reviewed,0),case when samples.reviewed>0 then samples.qualified end,samples.local_videos,samples.local_channels,
        case when samples.local_videos is not null then coalesce(comparable.n,0) end
    from markets cross join bounds left join totals on totals.country_code=code left join progress on progress.country_code=code
        left join samples on samples.country_code=code left join comparable on comparable.country_code=code
    on conflict (review_day,country_code) do update set
        target=excluded.target, video_rows=excluded.video_rows, unique_videos=excluded.unique_videos,
        unique_channels=excluded.unique_channels, country_chart=excluded.country_chart, topic_count=excluded.topic_count,
        incomplete_runs=excluded.incomplete_runs, reviewed_at=excluded.reviewed_at,
        verified_videos=excluded.verified_videos,travel_videos=excluded.travel_videos,travel_channels=excluded.travel_channels,
        reviewed_topics=excluded.reviewed_topics,qualified_topics=excluded.qualified_topics,local_travel_videos=excluded.local_travel_videos,
        local_travel_channels=excluded.local_travel_channels,comparable_travel_videos=excluded.comparable_travel_videos;
$$;
revoke all on function everycoll.review_youtube_day() from public, anon, authenticated;

create or replace view everycoll.briefing_cards with (security_invoker=true) as
select r.country_code,r.scope_key,r.scheduled_for,(r.observed_at at time zone 'Asia/Seoul')::date as issue_day,
  r.observed_at,r.expires_at,r.dashboard_allowed,e.preview || jsonb_build_object(
    'code',r.country_code,'topic',r.scope_key,'archiveDate',(r.observed_at at time zone 'Asia/Seoul')::date,
    'observedAt',r.observed_at,'scheduledFor',r.scheduled_for,'validUntil',r.expires_at,'status','succeeded',
    'categoryEvidenceVersion',r.parameters->'categoryEvidenceVersion','sample',r.parameters->'topicSample',
    'videoCount',e.video_count,'keywordCount',e.keyword_count) as card
from everycoll.briefing_editions e join everycoll.collection_runs r on r.id=e.run_id
where r.status='succeeded' and r.expires_at>now() and r.dataset='live' and r.access_scope='public'
  and r.platform='youtube' and r.source='category_top';

commit;
