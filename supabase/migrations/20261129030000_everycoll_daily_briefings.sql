begin;
alter table everycoll.youtube_keywords add column if not exists performance jsonb;
alter table everycoll.briefing_signups add column if not exists tracked_terms text[] not null default '{}';
create index if not exists briefing_signups_country on everycoll.briefing_signups(country_code);

create table if not exists everycoll.briefing_editions (
    run_id uuid primary key references everycoll.collection_runs on delete cascade,
    video_count integer not null, keyword_count integer not null, preview jsonb not null
);
create table if not exists everycoll.tracked_keyword_scores (
    run_id uuid primary key references everycoll.collection_runs on delete cascade,
    report jsonb not null check (jsonb_typeof(report)='object')
);
create table if not exists everycoll.briefing_outbox (
    subscriber text not null references everycoll.briefing_signups(manage_hash) on delete cascade,
    issue_day date not null, scheduled_for timestamptz not null, country_code text not null,
    topics text[] not null, terms text[] not null,
    anchor_run uuid not null references everycoll.collection_runs on delete cascade,
    expires_at timestamptz not null, prepared_at timestamptz not null default now(),
    delivery_status text not null default 'pending' check(delivery_status in ('pending','superseded')),
    primary key (subscriber,issue_day)
);
alter table everycoll.briefing_editions enable row level security;
alter table everycoll.tracked_keyword_scores enable row level security;
alter table everycoll.briefing_outbox enable row level security;
revoke all on everycoll.briefing_editions,everycoll.tracked_keyword_scores,everycoll.briefing_outbox from public,anon,authenticated;

-- Use the original observation time and only the ranked videos cited by each term.
create or replace function everycoll.build_chart_briefing(p_run uuid) returns void
language plpgsql security definer set search_path='' as $$
declare
    run everycoll.collection_runs%rowtype;
begin
    select * into run from everycoll.collection_runs where id=p_run and dataset='live' and platform='youtube'
      and access_scope='public' and source in ('most_popular','category_top') and status='succeeded' and expires_at>now();
    if not found then return; end if;
    with totals as materialized (
        select v.position,v.source_published_at,
          max(m.value) filter(where m.metric_name='statistics.viewCount') as views,
          max(m.value) filter(where m.metric_name='statistics.likeCount') as likes,
          max(m.value) filter(where m.metric_name='statistics.commentCount') as comments
        from everycoll.items v left join everycoll.metrics m on m.run_id=v.run_id and m.item_key=v.item_key
          and m.metric_scope='object_total' and m.period='lifetime'
        where v.run_id=p_run and v.kind='video' group by v.position,v.source_published_at
    ), samples as (
        select k.keyword_rank,v.views,
          case when v.source_published_at<=run.observed_at then v.views /
            greatest(1,extract(epoch from (run.observed_at-v.source_published_at))/86400) end as daily,
          case when v.views>0 then 100*(v.likes+v.comments)/v.views end as engagement
        from everycoll.youtube_keywords k cross join lateral jsonb_array_elements(k.evidence) e
        left join totals v on v.position=(e->>'rank')::integer
        where k.run_id=p_run and k.performance is null
    ), medians as (
        select keyword_rank,count(views) as n,count(daily) as dn,count(engagement) as en,
          percentile_cont(0.5) within group(order by views) as v,
          percentile_cont(0.5) within group(order by daily) as d,
          percentile_cont(0.5) within group(order by engagement) as e
        from samples group by keyword_rank
    )
    update everycoll.youtube_keywords k set performance=jsonb_build_object(
        'sampleSize',n,'dailyCount',dn,'engagementCount',en,'medianViews',v,'medianDailyViews',d,'medianEngagement',e,
        'score',case when n>0 then round((100*(60*v/(v+100000)+coalesce(30*d/(d+1000),0)+coalesce(10*e/(e+3),0)) /
            (60+case when dn>0 then 30 else 0 end+case when en>0 then 10 else 0 end))::numeric,1) end)
    from medians where k.run_id=p_run and k.keyword_rank=medians.keyword_rank;

    if run.source='category_top' then
        with words as materialized (
            select k.* from everycoll.youtube_keywords k where k.run_id=p_run order by k.keyword_rank limit 3
        ), videos as (
            select v.position,jsonb_build_object('rank',v.position,'videoId',v.external_id,'title',v.title,'channel',c.title,
              'thumbnail',v.attributes#>>'{thumbnails,medium,url}','chartOrigin',v.attributes->'chartOrigin') as video
            from everycoll.items v left join everycoll.items c on c.run_id=v.run_id and c.item_key='profile:'||v.author_external_id
            where v.run_id=p_run and v.kind='video' and v.position in (select best_video_rank from words)
        )
        insert into everycoll.briefing_editions (run_id,video_count,keyword_count,preview)
        select p_run,(select count(*) from everycoll.items where run_id=p_run and kind='video'),
          (select count(*) from everycoll.youtube_keywords where run_id=p_run),
          jsonb_build_object('keywords',coalesce((select jsonb_agg(jsonb_build_object(
            'rank',keyword_rank,'term',term,'videoCount',video_count,'channelCount',channel_count,
            'bestRank',best_video_rank,'performance',performance) order by keyword_rank) from words),'[]'::jsonb),
            'videos',coalesce((select jsonb_agg(video order by position) from videos),'[]'::jsonb))
        on conflict(run_id) do update set video_count=excluded.video_count,keyword_count=excluded.keyword_count,preview=excluded.preview;
    end if;
end;
$$;

create or replace function everycoll.tracked_searches(p_countries text[])
returns table(country_code text,term text,scope_key text) language sql stable security definer set search_path='' as $$
    select s.country_code,min(t),encode(sha256(convert_to(lower(t),'UTF8')),'hex')
    from everycoll.briefing_signups s cross join lateral unnest(s.tracked_terms) t
    where s.country_code=any(p_countries) group by s.country_code,lower(t) order by s.country_code,lower(t)
$$;

-- An issue belongs to one KST observation day and one scheduled batch. A short
-- successful chart is valid. A missing, failed, expired or other-day part is not.
create or replace function everycoll.queue_daily_briefings(p_slot timestamptz,p_country text default null) returns integer
language plpgsql security definer set search_path='' as $$
declare added integer;
begin
    if not exists(select 1 from everycoll.briefing_signups where p_country is null or country_code=p_country) then return 0; end if;
    with parts as materialized (
        select r.id,r.country_code,r.scope_key,r.source,(r.observed_at at time zone 'Asia/Seoul')::date as day,
          r.observed_at,r.expires_at from everycoll.collection_runs r
        where r.dataset='live' and r.platform='youtube' and r.status='succeeded' and r.scheduled_for=p_slot
          and r.expires_at>now() and (p_country is null or r.country_code=p_country) and
          ((r.source='category_top' and r.access_scope='public' and exists(select 1 from everycoll.briefing_editions e where e.run_id=r.id))
           or (r.source='tracked_keyword_score' and r.access_scope='owner' and exists(select 1 from everycoll.tracked_keyword_scores k where k.run_id=r.id)))
    ), complete as (
        select s.manage_hash,p.day,s.country_code,s.topics,s.tracked_terms,(array_agg(p.id order by p.expires_at,p.id))[1] as anchor,
          min(p.expires_at) as expiry
        from everycoll.briefing_signups s join parts p on p.country_code=s.country_code and
          ((p.source='category_top' and p.scope_key=any(s.topics)) or (p.source='tracked_keyword_score' and
            exists(select 1 from unnest(s.tracked_terms) t where encode(sha256(convert_to(lower(t),'UTF8')),'hex')=p.scope_key)))
        group by s.manage_hash,p.day,s.country_code,s.topics,s.tracked_terms,s.updated_at,s.consented_at
        having count(*) filter(where p.source='category_top')=cardinality(s.topics)
           and count(*) filter(where p.source='tracked_keyword_score')=cardinality(s.tracked_terms)
           and min(p.observed_at)>=greatest(s.updated_at,s.consented_at)
    )
    insert into everycoll.briefing_outbox(subscriber,issue_day,scheduled_for,country_code,topics,terms,anchor_run,expires_at)
    select manage_hash,day,p_slot,country_code,topics,tracked_terms,anchor,expiry from complete
    on conflict(subscriber,issue_day) do update set scheduled_for=excluded.scheduled_for,country_code=excluded.country_code,
      topics=excluded.topics,terms=excluded.terms,anchor_run=excluded.anchor_run,expires_at=excluded.expires_at,
      prepared_at=now(),delivery_status='pending' where everycoll.briefing_outbox.delivery_status='superseded';
    get diagnostics added=row_count;
    return added;
end;
$$;

create or replace function everycoll.on_briefing_observed() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if new.source in ('most_popular','category_top') and new.access_scope='public' then
        perform everycoll.build_chart_briefing(new.id);
    end if;
    if new.source in ('category_top','tracked_keyword_score') then
        perform everycoll.queue_daily_briefings(new.scheduled_for,new.country_code);
    end if;
    return new;
end;
$$;
create or replace trigger everycoll_chart_briefing after update of status on everycoll.collection_runs
for each row when (new.dataset='live' and new.platform='youtube' and new.status='succeeded' and old.status is distinct from new.status
    and new.source in ('most_popular','category_top','tracked_keyword_score')) execute function everycoll.on_briefing_observed();

create or replace function everycoll.prepare_daily_briefings(p_slot timestamptz) returns jsonb
language plpgsql security definer set search_path='' as $$
declare pending uuid;
begin
    for pending in select r.id from everycoll.collection_runs r where r.dataset='live' and r.platform='youtube' and r.access_scope='public'
      and r.scheduled_for=p_slot and r.status='succeeded' and r.expires_at>now() and r.source in ('most_popular','category_top')
      and ((r.source='category_top' and not exists(select 1 from everycoll.briefing_editions e where e.run_id=r.id))
        or exists(select 1 from everycoll.youtube_keywords k where k.run_id=r.id and k.performance is null))
    loop perform everycoll.build_chart_briefing(pending); end loop;
    perform everycoll.queue_daily_briefings(p_slot);
    return jsonb_build_object('editions',(select count(*) from everycoll.briefing_editions e join everycoll.collection_runs r
      on r.id=e.run_id where r.scheduled_for=p_slot and r.expires_at>now()),
      'trackedSearches',(select count(*) from everycoll.tracked_keyword_scores k join everycoll.collection_runs r
      on r.id=k.run_id where r.scheduled_for=p_slot and r.expires_at>now()),
      'preparedIssues',(select count(*) from everycoll.briefing_outbox where scheduled_for=p_slot and expires_at>now() and delivery_status='pending'));
end;
$$;

create or replace function everycoll.invalidate_changed_briefings() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    update everycoll.briefing_outbox set delivery_status='superseded' where subscriber=new.manage_hash and delivery_status='pending'
      and (country_code<>new.country_code or topics<>new.topics or terms<>new.tracked_terms);
    return new;
end;
$$;
create or replace trigger everycoll_briefing_preferences after update of country_code,topics,tracked_terms on everycoll.briefing_signups
for each row when ((old.country_code,old.topics,old.tracked_terms) is distinct from (new.country_code,new.topics,new.tracked_terms))
execute function everycoll.invalidate_changed_briefings();

revoke all on function everycoll.build_chart_briefing(uuid),everycoll.tracked_searches(text[]),
  everycoll.queue_daily_briefings(timestamptz,text),everycoll.on_briefing_observed(),everycoll.prepare_daily_briefings(timestamptz),
  everycoll.invalidate_changed_briefings() from public,anon,authenticated;
do $grant$
begin
    if exists(select 1 from pg_roles where rolname='everycoll_worker') then
        grant execute on function everycoll.tracked_searches(text[]),everycoll.prepare_daily_briefings(timestamptz) to everycoll_worker;
        grant insert on everycoll.tracked_keyword_scores to everycoll_worker;
        if not exists(select 1 from pg_policies where schemaname='everycoll' and tablename='tracked_keyword_scores' and policyname='collector_insert') then
            create policy collector_insert on everycoll.tracked_keyword_scores for insert to everycoll_worker
              with check(exists(select 1 from everycoll.collection_runs r where r.id=run_id and r.dataset='live'
                and r.platform='youtube' and r.source='tracked_keyword_score' and r.access_scope='owner' and r.status='running'));
        end if;
    end if;
end;
$grant$;
commit;
