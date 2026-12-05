begin;

-- The briefing reads the day as news: the fastest gains, videos whose views
-- multiplied, videos rising in several countries at once, and where the rises
-- are. Every figure still comes from two public observations three or more
-- hours apart.
create or replace function everycoll.discovery_report(d date) returns jsonb language sql stable set search_path='' as $$
    with obs as materialized (select * from everycoll.discovery_observations where day=d and expires_at>now()),
    ids as (select distinct video_id from obs),
    seen as (select i.video_id,s.first_at from ids i join everycoll.discovery_seen s on s.fingerprint=sha256(convert_to(i.video_id,'UTF8'))),
    growth as materialized (select * from everycoll.discovery_comparisons(d,false)),
    visible as materialized (select * from everycoll.discovery_comparisons(d,true) where rising),
    cards as materialized (
        select v.video_id,v.hourly,v.before_views,v.after_views,m.markets,
            jsonb_build_object('id',v.video_id,'title',v.title,'from',v.from_at,'to',v.to_at,'increase',v.gain::text,
                'before',v.before_views::text,'after',v.after_views::text,'published',v.published_at,
                'hourly',round(v.hourly)::text,'markets',to_jsonb(m.markets),
                'evidence',(select jsonb_build_object('market',o.market,'route',o.route,'detail',o.detail)
                    from obs o where o.video_id=v.video_id and o.displayable order by
                    case o.route when 'trend_search' then 0 when 'channel_upload' then 1 when 'exploration' then 2 else 3 end,
                    o.observed_at desc,o.market,o.detail limit 1)) as card
        from visible v cross join lateral (select coalesce(array_agg(distinct o.market order by o.market),'{}') as markets
            from obs o where o.video_id=v.video_id and o.displayable) m
    ),
    leaders as (select * from cards order by hourly desc,video_id limit 12),
    surges as (select *,after_views/before_views as ratio from cards
        where before_views>=1000 and after_views>=before_views*1.5 order by after_views/before_views desc,video_id limit 8),
    shared as (select * from cards where cardinality(markets)>=2 order by cardinality(markets) desc,hourly desc,video_id limit 6),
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
        'updatedAt',(select max(observed_at) from obs),
        'risingByMarket',(select coalesce(jsonb_object_agg(market,n),'{}'::jsonb) from
            (select market,count(*) as n from cards c cross join lateral unnest(c.markets) market group by market) places),
        'rising',coalesce((select jsonb_agg(card order by hourly desc,video_id) from leaders),'[]'::jsonb),
        'surges',coalesce((select jsonb_agg(card order by ratio desc,video_id) from surges),'[]'::jsonb),
        'shared',coalesce((select jsonb_agg(card order by cardinality(markets) desc,hourly desc,video_id) from shared),'[]'::jsonb),
        'pending',coalesce((select jsonb_agg(jsonb_build_object('id',video_id,'title',title,'at',observed_at,'views',views::text,
            'evidence',jsonb_build_object('market',market,'route',route,'detail',detail)) order by position,published_at desc,video_id) from preview),'[]'::jsonb),
        'events',coalesce((select jsonb_agg(to_jsonb(e) order by creators desc,market,detail) from events e),'[]'::jsonb))
    from counts;
$$;

-- The stored daily totals keep counts only, not the day's video lists.
create or replace function everycoll.discovery_maintenance() returns void language plpgsql security definer set search_path='' as $$
declare today date := (now() at time zone 'Asia/Seoul')::date; n integer; d date; summary jsonb;
begin
    foreach d in array array[today-1,today] loop
        n := everycoll.import_discovery(d,80);
        if n>0 or d=today or not exists(select from everycoll.discovery_daily_totals t where t.day=d and t.report->>'closedAt' is not null) then
            summary := everycoll.discovery_report(d);
            insert into everycoll.discovery_daily_totals values(d,(summary-'events'-'rising'-'pending'-'surges'-'shared')||
                jsonb_build_object('closedAt',case when d<today and n=0 then now() end))
            on conflict(day) do update set report=excluded.report;
        end if;
    end loop;
    delete from everycoll.discovery_observations where expires_at<=now();
    delete from everycoll.discovery_slots where slot<now()-interval '7 days';
end $$;
revoke all on function everycoll.discovery_report(date),everycoll.discovery_maintenance() from public,anon,authenticated;
commit;
