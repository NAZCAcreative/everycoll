begin;

-- Keep the existing run-keyed storage and grants for expanded national charts.
alter policy kr_chart_work_access on everycoll.kr_chart_work using (
    exists (select 1 from everycoll.collection_runs r where r.id=run_id and r.dataset='live' and
      r.platform='youtube' and r.source='most_popular' and r.scope_key='chart:categories1000' and
      r.access_scope='public' and r.country_code in ('KR','US') and r.status='succeeded' and r.expires_at>now())
);

create or replace function everycoll.kr_chart_sources(base_id uuid)
returns table(kind text, topic text, genre text, page_key text, fetched_at timestamptz, items jsonb)
language sql stable security definer set search_path = '' as $$
    with base as (
        select * from everycoll.collection_runs
        where id=base_id and dataset='live' and platform='youtube' and source='most_popular'
          and country_code in ('KR','US') and access_scope='public' and scope_key='chart:categories1000'
          and status='succeeded' and expires_at>now()
    ), sources as (
        select r.id,r.scope_key,r.source,r.parameters,b.observed_at as base_at
        from base b join everycoll.collection_runs r on r.scheduled_for=b.scheduled_for and r.country_code=b.country_code
        where r.dataset='live' and r.platform='youtube' and r.access_scope='public'
          and r.status='succeeded' and r.expires_at>now() and (r.id=b.id or
            (r.source='category_top' and r.parameters->>'regionCode'=b.country_code))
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

create or replace view everycoll.kr_registered_chart_videos with (security_invoker=true) as
select v.run_id,v.position,v.video_id,v.views,v.video || jsonb_strip_nulls(jsonb_build_object(
    'channelCountry',r.country_code,'channelCountryCheckedAt',coalesce(v.video->>'channelCountryCheckedAt',p.checked_at::text))) as video
from everycoll.kr_chart_videos v
join everycoll.collection_runs r on r.id=v.run_id and r.country_code in ('KR','US')
left join everycoll.kr_chart_registrations p on p.run_id=v.run_id and p.channel_id=v.video->>'channelId'
where coalesce(v.video->>'channelCountry',v.video#>>'{chartOrigin,channelCountry}',p.country_code)=r.country_code;

commit;
