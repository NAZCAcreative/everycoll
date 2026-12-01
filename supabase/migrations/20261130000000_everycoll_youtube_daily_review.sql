begin;

create table if not exists everycoll.youtube_daily_reviews (
    review_day date not null,
    country_code text not null,
    target integer not null,
    video_rows integer not null,
    unique_videos integer not null,
    unique_channels integer not null,
    country_chart boolean not null,
    topic_count integer not null,
    incomplete_runs integer not null,
    reviewed_at timestamptz not null,
    primary key (review_day, country_code)
);
alter table everycoll.youtube_daily_reviews enable row level security;
revoke all on everycoll.youtube_daily_reviews from public, anon, authenticated;
alter table everycoll.youtube_daily_reviews
    add column if not exists verified_videos integer,
    add column if not exists travel_videos integer,
    add column if not exists travel_channels integer;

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
        select r.id,r.country_code,r.source,r.scope_key,r.status,r.parameters
        from everycoll.collection_runs r join markets on code=r.country_code cross join bounds
        where r.dataset='live' and r.platform='youtube' and r.access_scope='public'
          and r.source in ('most_popular','category_top')
          and coalesce(r.observed_at,r.scheduled_for)>=start_at and coalesce(r.observed_at,r.scheduled_for)<end_at
    ), progress as (
        select country_code, bool_or(source='most_popular' and status='succeeded') as country_chart,
            count(distinct scope_key) filter (where source='category_top' and status='succeeded') as topic_count,
            count(*) filter (where status<>'succeeded' or parameters->>'channelSearchUnavailable'='true') as incomplete_runs
        from runs group by country_code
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
         verified_videos,travel_videos,travel_channels)
    select d,code,100000,coalesce(video_rows,0),coalesce(unique_videos,0),coalesce(unique_channels,0),
        coalesce(country_chart,false),coalesce(topic_count,0),coalesce(incomplete_runs,0),now(),
        coalesce(verified_videos,0),coalesce(travel_videos,0),coalesce(travel_channels,0)
    from markets cross join bounds left join totals on totals.country_code=code left join progress on progress.country_code=code
    on conflict (review_day,country_code) do update set
        target=excluded.target, video_rows=excluded.video_rows, unique_videos=excluded.unique_videos,
        unique_channels=excluded.unique_channels, country_chart=excluded.country_chart, topic_count=excluded.topic_count,
        incomplete_runs=excluded.incomplete_runs, reviewed_at=excluded.reviewed_at,
        verified_videos=excluded.verified_videos,travel_videos=excluded.travel_videos,travel_channels=excluded.travel_channels;
$$;
revoke all on function everycoll.review_youtube_day() from public, anon, authenticated;

commit;
