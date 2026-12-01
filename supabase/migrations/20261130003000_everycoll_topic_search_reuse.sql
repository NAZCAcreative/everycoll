begin;

-- A repeat run can reuse today's ordered search IDs while fetching fresh video
-- metrics and channel profiles. The worker can read only this public projection.
create or replace function everycoll.youtube_topic_search_pages(markets text[], search_version integer)
returns table(market text, topic text, page jsonb)
language sql stable security definer set search_path = '' as $$
    with hit as (
        select distinct on (r.country_code,r.scope_key,p.response_key)
            r.country_code,r.scope_key,p.response_key,p.fetched_at,p.payload
        from everycoll.collection_runs r join everycoll.api_responses p on p.run_id=r.id
        where r.dataset='live' and r.platform='youtube' and r.source='category_top' and r.access_scope='public'
          and r.status='succeeded' and r.expires_at>now() and r.country_code=any(markets)
          and r.parameters->>'regionCode'=r.country_code and r.parameters->>'localChannelSearch'=search_version::text
          and r.scope_key in ('travel','education','food','fashion','beauty','fitness','business','hobby')
          and (p.response_key='local:search' or (r.scope_key='travel' and p.response_key='local:popular-search'))
          and p.endpoint='/youtube/v3/search' and p.http_status=200 and jsonb_typeof(p.payload->'items')='array'
          and p.fetched_at>=date_trunc('day',now() at time zone 'Asia/Seoul') at time zone 'Asia/Seoul'
          and p.fetched_at<=now()
        order by r.country_code,r.scope_key,p.response_key,p.fetched_at desc,r.scheduled_for desc
    )
    select country_code::text,scope_key,jsonb_build_object('response_key',response_key,'endpoint','/youtube/v3/search',
        'fetched_at',fetched_at,'http_status',200,'payload',jsonb_build_object('items',coalesce((
            select jsonb_agg(case when item#>>'{id,videoId}' ~ '^[a-zA-Z0-9_-]{11}$'
                then jsonb_build_object('id',jsonb_build_object('videoId',item#>>'{id,videoId}'))
                else '{}'::jsonb end order by ord)
            from jsonb_array_elements(payload->'items') with ordinality as entries(item,ord) where ord<=50
        ),'[]'::jsonb))) from hit;
$$;
revoke all on function everycoll.youtube_topic_search_pages(text[],integer) from public, anon, authenticated;
do $$ begin
    if exists(select from pg_roles where rolname='everycoll_worker') then
        grant execute on function everycoll.youtube_topic_search_pages(text[],integer) to everycoll_worker;
    end if;
end $$;
commit;
