begin;

-- The dated national run owns the expansion, including its retention period.
create table everycoll.kr_chart_work (
    run_id uuid primary key references everycoll.collection_runs(id) on delete cascade,
    cursor jsonb not null,
    api_calls integer not null default 0 check (api_calls >= 0),
    outcome text not null default 'collecting',
    updated_at timestamptz not null default now()
);
create table everycoll.kr_chart_videos (
    run_id uuid not null references everycoll.kr_chart_work(run_id) on delete cascade,
    video_id text not null check (video_id ~ '^[a-zA-Z0-9_-]{11}$'),
    position integer not null check (position > 0),
    views numeric(30,0) not null check (views >= 0),
    video jsonb not null check (video->>'videoId' = video_id),
    primary key(run_id,video_id),
    unique(run_id,position)
);
alter table everycoll.kr_chart_work enable row level security;
alter table everycoll.kr_chart_videos enable row level security;
revoke all on everycoll.kr_chart_work, everycoll.kr_chart_videos from public, anon, authenticated;

-- Expose only the public Korean evidence for this particular 09:00 batch.
create function everycoll.kr_chart_sources(base_id uuid)
returns table(kind text, topic text, genre text, page_key text, fetched_at timestamptz, items jsonb)
language sql stable security definer set search_path = '' as $$
    with base as (
        select * from everycoll.collection_runs
        where id=base_id and dataset='live' and platform='youtube' and source='most_popular'
          and country_code='KR' and access_scope='public' and scope_key='chart:categories1000'
          and status='succeeded' and expires_at>now()
    ), sources as (
        select r.id,r.scope_key,r.source,r.parameters,b.observed_at as base_at
        from base b join everycoll.collection_runs r on r.scheduled_for=b.scheduled_for
        where r.dataset='live' and r.platform='youtube' and r.country_code='KR' and r.access_scope='public'
          and r.status='succeeded' and r.expires_at>now() and (r.id=b.id or
            (r.source='category_top' and r.parameters->>'regionCode'='KR'))
          and (r.observed_at at time zone 'Asia/Seoul')::date=(b.observed_at at time zone 'Asia/Seoul')::date
    )
    select 'positions','','','',b.observed_at,jsonb_agg(jsonb_build_object(
        'id',v.external_id,'rank',v.position,'origin',v.attributes->'chartOrigin') order by v.position)
    from base b join everycoll.items v on v.run_id=b.id and v.kind='video' and v.position between 1 and 1000
    group by b.observed_at
    union all
    select case when r.source='most_popular' then 'base' when p.response_key like 'local:%' then 'local' else 'genre' end,
        r.scope_key,r.parameters->>'videoCategoryId',p.response_key,p.fetched_at,p.payload->'items'
    from sources r join everycoll.api_responses p on p.run_id=r.id
    where p.http_status=200 and jsonb_typeof(p.payload->'items')='array'
      and (p.fetched_at at time zone 'Asia/Seoul')::date=(r.base_at at time zone 'Asia/Seoul')::date
      and ((p.endpoint='/youtube/v3/videos' and (p.response_key ~ '^chart(:[0-9]+)?$'
            or (r.source='most_popular' and p.response_key ~ '^category:[0-9]+(:[0-9]+)?$')))
        or (r.source='category_top' and (
          (p.endpoint='/youtube/v3/channels' and p.response_key ~ '^local:(channels|(regional|popular|reference|discovered)-channels|travel-channels:[0-9a-f]{24})$')
          or (p.endpoint='/youtube/v3/videos' and p.response_key ~ '^local:(videos|(regional|popular|reference|discovered)-videos|travel-videos:[0-9a-f]{24})$')
          or (p.endpoint='/youtube/v3/search' and p.response_key in ('local:search','local:popular-search'))
          or (p.endpoint='/youtube/v3/playlistItems' and p.response_key ~ '^local:(uploads:UC[a-zA-Z0-9_-]{22}|travel-uploads:UC[a-zA-Z0-9_-]{22}:[0-9]+)$'))))
$$;
revoke all on function everycoll.kr_chart_sources(uuid) from public, anon, authenticated;

-- Run after creating the worker role too when provisioning a new database.
create policy kr_chart_work_access on everycoll.kr_chart_work for all using (
    exists (select 1 from everycoll.collection_runs r where r.id=run_id and r.dataset='live' and
      r.platform='youtube' and r.source='most_popular' and r.scope_key='chart:categories1000' and
      r.access_scope='public' and r.country_code='KR' and r.status='succeeded' and r.expires_at>now())
);
create policy kr_chart_video_access on everycoll.kr_chart_videos for all using (
    exists (select 1 from everycoll.kr_chart_work w where w.run_id=kr_chart_videos.run_id)
);
do $$ begin
    if exists (select 1 from pg_roles where rolname='everycoll_worker') then
        grant select, insert, update on everycoll.kr_chart_work to everycoll_worker;
        grant select, insert on everycoll.kr_chart_videos to everycoll_worker;
        grant execute on function everycoll.kr_chart_sources(uuid) to everycoll_worker;
    end if;
end $$;
commit;
