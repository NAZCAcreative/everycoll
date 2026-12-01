begin;

create table everycoll.discovery_observations (
    observed_at timestamptz not null,
    day date generated always as ((observed_at at time zone 'Asia/Seoul')::date) stored,
    video_id text not null check (video_id ~ '^[a-zA-Z0-9_-]{11}$'),
    channel_id text not null check (channel_id ~ '^UC[a-zA-Z0-9_-]{22}$'),
    title text not null check (title <> ''),
    published_at timestamptz not null check (published_at <= observed_at),
    views numeric(20,0) not null check (views >= 0),
    market text not null check (market in ('KR','JP','TH','VN','US','PH','LK','RU','IN','ID')),
    route text not null check (route in ('country_chart','category_chart','topic_search','channel_upload','trend_search','exploration')),
    detail text not null check (detail <> ''),
    recheck boolean not null default false,
    displayable boolean not null default false,
    expires_at timestamptz not null check (expires_at > observed_at),
    primary key (video_id,observed_at,market,route,detail)
);
create index discovery_day_video on everycoll.discovery_observations(day,video_id,observed_at);
create index discovery_expiry on everycoll.discovery_observations(expires_at);
-- Keep only a fingerprint and our own detection time beyond source retention.
create table everycoll.discovery_seen (fingerprint bytea primary key, first_at timestamptz not null);
create table everycoll.discovery_imports (run_id uuid primary key references everycoll.collection_runs(id) on delete cascade);
create table everycoll.discovery_daily_totals (day date primary key, report jsonb not null);
create table everycoll.discovery_trend_matches (
    day date not null,market text not null,term text not null,video_id text not null,
    trend_at timestamptz not null,video_at timestamptz not null,expires_at timestamptz not null,
    primary key(day,market,term,video_id)
);
alter table everycoll.discovery_trend_matches enable row level security;
create table everycoll.discovery_slots (
    slot timestamptz primary key, token uuid not null, started_at timestamptz not null, completed_at timestamptz, result jsonb
);
alter table everycoll.discovery_observations enable row level security;
alter table everycoll.discovery_seen enable row level security;
alter table everycoll.discovery_imports enable row level security;
alter table everycoll.discovery_daily_totals enable row level security;
alter table everycoll.discovery_slots enable row level security;

create function everycoll.discovery_remember() returns trigger language plpgsql set search_path='' as $$
begin
    insert into everycoll.discovery_seen as s
    select sha256(convert_to(video_id,'UTF8')),min(observed_at) from inserted group by video_id
    on conflict(fingerprint) do update set first_at=excluded.first_at where excluded.first_at<s.first_at;
    return null;
end $$;
create trigger discovery_remember after insert on everycoll.discovery_observations
referencing new table as inserted for each statement execute function everycoll.discovery_remember();

-- Import original chart pages and country-verified channel discoveries. A regional
-- page embedded in another topic is a copy with its original measurement time.
create function everycoll.import_discovery(d date, batch_size integer default 40) returns integer
language plpgsql security definer set search_path='' as $$
declare n integer; start_at timestamptz := d::timestamp at time zone 'Asia/Seoul';
begin
    if not pg_try_advisory_xact_lock(hashtextextended('everycoll:discovery-import',0)) then return 0; end if;
    with runs as materialized (
        select r.* from everycoll.collection_runs r
        where r.dataset='live' and r.platform='youtube' and r.access_scope='public' and r.status='succeeded'
          and r.source in ('most_popular','category_top') and r.expires_at>now()
          and r.country_code in ('KR','JP','TH','VN','US','PH','LK','RU','IN','ID')
          and r.parameters->>'regionCode'=r.country_code and r.observed_at>=start_at
          and r.observed_at<start_at+interval '24 hours' and r.observed_at<=now()
          and not exists(select from everycoll.discovery_imports z where z.run_id=r.id)
        order by r.observed_at,r.id limit greatest(1,least(batch_size,250))
    ), pages as (
        select p.fetched_at as at,v->>'id' as vid,v#>>'{snippet,channelId}' as channel,v#>>'{snippet,title}' as title,
            v#>>'{snippet,publishedAt}' as published,v#>>'{statistics,viewCount}' as views,r.country_code as market,
            case when r.source='most_popular' and split_part(p.response_key,':',1)='chart' then 'country_chart' else 'category_chart' end as route,
            case when r.source='category_top' then 'genre:'||(r.parameters->>'videoCategoryId')
                 when p.response_key like 'category:%' then 'genre:'||split_part(p.response_key,':',2) else 'mostPopular' end as detail,
            v->'status' as status,v#>'{contentDetails,regionRestriction}' as restrictions,r.expires_at,r.dashboard_allowed
        from runs r join everycoll.api_responses p on p.run_id=r.id
        cross join lateral jsonb_array_elements(case when jsonb_typeof(p.payload->'items')='array' then p.payload->'items' else '[]'::jsonb end) v
        where p.endpoint='/youtube/v3/videos' and p.http_status=200
          and ((r.source='most_popular' and r.parameters->>'chart'='mostPopular' and p.response_key ~ '^(chart(:[0-9]+)?|category:[0-9]+(:[0-9]+)?)$')
            or (r.source='category_top' and r.parameters->>'videoCategoryId' ~ '^[0-9]+$' and p.response_key ~ '^chart:[0-9]+$'))
    ), local_hits as (
        select (i.attributes#>>'{chartOrigin,observedAt}')::timestamptz as at,i.external_id,i.author_external_id,i.title,
            i.source_published_at::text,m.value::text,r.country_code,
            case i.attributes#>>'{chartOrigin,type}' when 'channelFeed' then 'channel_upload' else 'topic_search' end,r.scope_key,
            i.attributes->'status',i.attributes#>'{contentDetails,regionRestriction}',r.expires_at,r.dashboard_allowed
        from runs r join everycoll.items i on i.run_id=r.id and i.kind='video'
        join everycoll.metrics m on m.run_id=i.run_id and m.item_key=i.item_key and m.metric_name='statistics.viewCount'
            and m.metric_scope='object_total' and m.period='lifetime'
        where r.source='category_top' and i.attributes#>>'{chartOrigin,type}' in ('channelSearch','channelFeed')
          and i.attributes#>>'{chartOrigin,country}'=r.country_code and i.attributes#>>'{chartOrigin,channelCountry}'=r.country_code
          and i.attributes#>>'{chartOrigin,basis}'<>'' and pg_input_is_valid(i.attributes#>>'{chartOrigin,observedAt}','timestamptz')
    ), combined as (select * from pages union all select * from local_hits), saved as (
        insert into everycoll.discovery_observations(observed_at,video_id,channel_id,title,published_at,views,market,route,detail,expires_at,displayable)
        select at,vid,channel,title,published::timestamptz,views::numeric,market,route,detail,least(expires_at,at+interval '30 days'),dashboard_allowed
        from combined where vid ~ '^[a-zA-Z0-9_-]{11}$' and channel ~ '^UC[a-zA-Z0-9_-]{22}$'
          and title<>'' and views ~ '^[0-9]{1,20}(\.0+)?$' and detail<>'' and at<=now() and at>now()-interval '30 days'
          and case when pg_input_is_valid(published,'timestamptz') then published::timestamptz<=at else false end
          and status->>'privacyStatus'='public' and (restrictions->'allowed' is null or (restrictions->'allowed') ? market)
          and not coalesce((restrictions->'blocked') ? market,false)
        on conflict do nothing
    )
    insert into everycoll.discovery_imports select id from runs on conflict do nothing;
    get diagnostics n = row_count;
    return n;
end $$;

-- Measure from genuinely distinct timestamps. Use the most recent eligible
-- baseline at least three hours before the last read, on the same Seoul day.
create or replace function everycoll.discovery_comparisons(d date, public_only boolean)
returns table(video_id text,channel_id text,title text,published_at timestamptz,from_at timestamptz,to_at timestamptz,
    before_views numeric,after_views numeric,gain numeric,hourly numeric,rising boolean) language sql stable set search_path='' as $$
    with samples as materialized (
        select distinct on(o.video_id,o.observed_at) o.video_id,o.channel_id,o.title,o.published_at,o.observed_at,o.views
        from everycoll.discovery_observations o where o.day=d and o.expires_at>now() and (not public_only or o.displayable)
        order by o.video_id,o.observed_at,o.views desc
    ), last_sample as (select distinct on(s.video_id) s.* from samples s order by s.video_id,s.observed_at desc),
    pairs as (
        select distinct on(l.video_id) l.video_id,l.channel_id,l.title,l.published_at,s.observed_at as a,l.observed_at as b,
            s.views as v1,l.views as v2
        from last_sample l join samples s on s.video_id=l.video_id and s.observed_at<=l.observed_at-interval '3 hours'
        order by l.video_id,s.observed_at desc
    ), speeds as (
        select p.*,(v2-v1)*3600/extract(epoch from b-a) as speed,
            case when b-p.published_at<interval '2 days' then 1 when b-p.published_at<interval '7 days' then 2 else 3 end as age_group
        from pairs p
    ), ranked as (
        select s.*,cume_dist() over(partition by age_group order by speed desc) as share,count(*) over(partition by age_group) as cohort from speeds s
    )
    select r.video_id,r.channel_id,r.title,r.published_at,a,b,v1,v2,v2-v1,speed,
        cohort>=10 and share<=0.10 and v2-v1>=1000 from ranked r;
$$;

create or replace function everycoll.discovery_report(d date) returns jsonb language sql stable set search_path='' as $$
    with obs as materialized (select * from everycoll.discovery_observations where day=d and expires_at>now()),
    ids as (select distinct video_id from obs),
    seen as (select i.video_id,s.first_at from ids i join everycoll.discovery_seen s on s.fingerprint=sha256(convert_to(i.video_id,'UTF8'))),
    growth as materialized (select * from everycoll.discovery_comparisons(d,false)),
    visible as materialized (select * from everycoll.discovery_comparisons(d,true) where rising),
    leaders as (select * from visible order by hourly desc,video_id limit 12),
    recent_channels as (
        select distinct on(o.channel_id) o.* from obs o where o.displayable and not exists(select from leaders)
        order by o.channel_id,o.published_at desc,o.observed_at desc,o.video_id,o.market
    ), candidates as (
        select *,row_number() over(partition by market order by published_at desc,observed_at desc,video_id) as position from recent_channels
    ), preview as (select * from candidates order by position,published_at desc,video_id limit 6),
    signals as (
        select o.market,o.detail,v.channel_id,v.video_id,v.title,v.hourly
        from obs o join visible v using(video_id) where o.displayable and o.route='trend_search'
        union all
        select m.market,m.term,v.channel_id,v.video_id,v.title,v.hourly
        from everycoll.discovery_trend_matches m join visible v using(video_id)
        where m.day=d and m.expires_at>now() and exists(select from obs o where o.video_id=v.video_id and o.market=m.market and o.displayable)
    ), proof as (
        select distinct on(market,detail,channel_id) * from signals order by market,detail,channel_id,hourly desc,video_id
    ), shared_terms as (
        select market,detail,w from proof p cross join lateral regexp_split_to_table(lower(p.title),'[^[:alnum:]]+') w
        where length(w)>=3 and position(w in lower(detail))=0
          and w not in ('the','for','this','that','with','how','and','news','breaking','live','shorts','youtube','video','full','공식영상','실시간','쇼츠')
        group by market,detail,w having count(distinct channel_id)>=2
    ), events as (
        select market,detail,count(*) as creators,jsonb_agg(jsonb_build_object('id',video_id,'title',title) order by hourly desc) as videos
        from proof p where exists(select from shared_terms s where s.market=p.market and s.detail=p.detail and s.w=any(regexp_split_to_array(lower(p.title),'[^[:alnum:]]+')))
        group by market,detail having count(*)>=2 and count(distinct lower(trim(title)))>=2 order by count(*) desc,market,detail limit 5
    ), counts as (
        select count(*) as total,count(*) filter(where (first_at at time zone 'Asia/Seoul')::date=d) as fresh from seen
    )
    select jsonb_build_object('day',d,'target',10000,'uniqueVideos',total,'firstSeen',fresh,'continuing',total-fresh,
        'reobserved',(select count(*) from growth),'risingCount',(select count(*) from growth where rising),
        'medianDiscoveryHours',(select round(percentile_cont(0.5) within group(order by extract(epoch from s.first_at-g.published_at)/3600)::numeric,1)
            from growth g join seen s using(video_id) where g.rising and s.first_at>=g.published_at),
        'sources',(select coalesce(jsonb_object_agg(route,n),'{}'::jsonb) from
            (select route,count(distinct video_id) as n from obs group by route) routes),
        'trendMatches',(select count(distinct video_id) from everycoll.discovery_trend_matches where day=d and expires_at>now()),
        'updatedAt',(select max(observed_at) from obs),'rising',coalesce((select jsonb_agg(jsonb_build_object('id',video_id,'title',title,
            'from',from_at,'to',to_at,'increase',gain::text,'before',before_views::text,'after',after_views::text,
            'evidence',(select jsonb_build_object('market',o.market,'route',o.route,'detail',o.detail)
                from obs o where o.video_id=l.video_id and o.displayable order by
                case o.route when 'trend_search' then 0 when 'channel_upload' then 1 when 'exploration' then 2 else 3 end,o.observed_at desc,o.market,o.detail limit 1))
            order by hourly desc,video_id) from leaders l),'[]'::jsonb),
        'pending',coalesce((select jsonb_agg(jsonb_build_object('id',video_id,'title',title,'at',observed_at,'views',views::text,
            'evidence',jsonb_build_object('market',market,'route',route,'detail',detail)) order by position,published_at desc,video_id) from preview),'[]'::jsonb),
        'events',coalesce((select jsonb_agg(to_jsonb(e) order by creators desc,market,detail) from events e),'[]'::jsonb))
    from counts;
$$;

create or replace function everycoll.discovery_maintenance() returns void language plpgsql security definer set search_path='' as $$
declare today date := (now() at time zone 'Asia/Seoul')::date; n integer; d date; summary jsonb;
begin
    foreach d in array array[today-1,today] loop
        n := everycoll.import_discovery(d,80);
        if n>0 or d=today or not exists(select from everycoll.discovery_daily_totals t where t.day=d and t.report->>'closedAt' is not null) then
            summary := everycoll.discovery_report(d);
            insert into everycoll.discovery_daily_totals values(d,(summary-'events'-'rising'-'pending')||
                jsonb_build_object('closedAt',case when d<today and n=0 then now() end))
            on conflict(day) do update set report=excluded.report;
        end if;
    end loop;
    delete from everycoll.discovery_observations where expires_at<=now();
    delete from everycoll.discovery_slots where slot<now()-interval '7 days';
end $$;
revoke all on function everycoll.discovery_remember(),everycoll.import_discovery(date,integer),everycoll.discovery_comparisons(date,boolean),
    everycoll.discovery_report(date),everycoll.discovery_maintenance() from public,anon,authenticated;
commit;
