begin;
-- Count exactly the national pages, separately from supplemental category pages.
create or replace function everycoll.national_chart_coverage(run uuid) returns jsonb
language sql stable security definer set search_path='' as $$
    with pages as materialized (
        select case when response_key='chart' then 1 else split_part(response_key,':',2)::integer end as page,payload
        from everycoll.api_responses where run_id=run and endpoint='/youtube/v3/videos'
          and response_key ~ '^chart(:[0-9]+)?$' and jsonb_typeof(payload->'items')='array'
    ), ids as (select v->>'id' as id from pages cross join lateral jsonb_array_elements(payload->'items') v)
    select case when exists(select 1 from pages) then jsonb_build_object(
        'pages',(select count(*) from pages),'returned',(select count(*) from ids),
        'distinctVideos',(select count(distinct id) from ids),'lastPageHasNext',
        (select coalesce(payload->>'nextPageToken','')<>'' from pages order by page desc limit 1)) end
$$;
create or replace function everycoll.record_national_coverage() returns trigger
language plpgsql security definer set search_path='' as $$
declare coverage jsonb;
begin
    coverage := everycoll.national_chart_coverage(new.id);
    if coverage is not null then new.parameters := new.parameters || jsonb_build_object('chartCoverage',coverage); end if;
    return new;
end;
$$;
revoke all on function everycoll.national_chart_coverage(uuid),everycoll.record_national_coverage() from public,anon,authenticated;
create or replace trigger everycoll_national_coverage before update of status on everycoll.collection_runs
for each row when (new.dataset='live' and new.platform='youtube' and new.source='most_popular' and new.access_scope='public'
    and new.status='succeeded' and old.status is distinct from new.status) execute function everycoll.record_national_coverage();
with prior as materialized (
    select r.id,everycoll.national_chart_coverage(r.id) as coverage from everycoll.collection_runs r
    where r.dataset='live' and r.platform='youtube' and r.source='most_popular' and r.access_scope='public'
      and r.expires_at>now() and r.status='succeeded' and not r.parameters ? 'chartCoverage'
)
update everycoll.collection_runs r set parameters=r.parameters || jsonb_build_object('chartCoverage',p.coverage)
from prior p where p.id=r.id and p.coverage is not null;
commit;
