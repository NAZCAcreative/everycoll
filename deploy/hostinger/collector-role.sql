-- Run once as the project database administrator. Set the login password with
-- psql's \password everycoll_worker after the transaction commits.
begin;
create role everycoll_worker login nosuperuser nocreatedb nocreaterole noreplication nobypassrls;
grant usage on schema everycoll to everycoll_worker;
grant select, insert, update, delete on everycoll.collection_runs to everycoll_worker;
grant usage on sequence everycoll.metrics_id_seq to everycoll_worker;
grant execute on function everycoll.purge_expired_runs() to everycoll_worker;
do $$ begin
    if to_regclass('everycoll.kr_chart_registrations') is not null then
        grant select,insert on everycoll.kr_chart_registrations to everycoll_worker;
        grant select on everycoll.kr_registered_chart_videos to everycoll_worker;
    end if;
    if to_regprocedure('everycoll.kr_chart_sources(uuid)') is not null then
        grant execute on function everycoll.kr_chart_sources(uuid) to everycoll_worker;
        grant select, insert, update on everycoll.kr_chart_work to everycoll_worker;
        grant select, insert on everycoll.kr_chart_videos to everycoll_worker;
    end if;
    if to_regprocedure('public.everycoll_discovery_task(text,jsonb)') is not null then
        grant execute on function public.everycoll_discovery_task(text,jsonb) to everycoll_worker;
    end if;
    if to_regclass('everycoll.collection_countries') is not null then
        grant select on everycoll.collection_countries to everycoll_worker;
        if not exists (select 1 from pg_policies where schemaname = 'everycoll'
            and tablename = 'collection_countries' and policyname = 'collector_read_countries') then
            create policy collector_read_countries on everycoll.collection_countries
                for select to everycoll_worker using (true);
        end if;
    end if;
    if to_regprocedure('everycoll.collection_request(text,jsonb)') is not null then
        grant execute on function everycoll.collection_request(text,jsonb) to everycoll_worker;
    end if;
    if to_regprocedure('everycoll.youtube_topic_search_pages(text[],integer)') is not null then
        grant execute on function everycoll.youtube_topic_search_pages(text[],integer) to everycoll_worker;
    end if;
end $$;

create policy collector_read_runs on everycoll.collection_runs for select to everycoll_worker
    using (dataset = 'live' or expires_at <= now());
create policy collector_start_runs on everycoll.collection_runs for insert to everycoll_worker
    with check (dataset = 'live');
create policy collector_update_runs on everycoll.collection_runs for update to everycoll_worker
    using (dataset = 'live') with check (dataset = 'live');
create policy collector_remove_expired on everycoll.collection_runs for delete to everycoll_worker
    using (expires_at <= now());

do $policies$
declare
    child text;
begin
    foreach child in array array['api_responses','items','item_links','metrics','explanations'] loop
        execute format('grant insert on everycoll.%I to everycoll_worker', child);
        execute format('create policy collector_insert on everycoll.%I for insert to everycoll_worker
            with check (exists (select 1 from everycoll.collection_runs r
                where r.id = run_id and r.dataset = ''live'' and r.status = ''running''))', child);
    end loop;
end;
$policies$;
do $keywords$
begin
    if to_regclass('everycoll.youtube_keywords') is not null then
        grant insert on everycoll.youtube_keywords to everycoll_worker;
        create policy collector_insert on everycoll.youtube_keywords for insert to everycoll_worker
            with check (exists (select 1 from everycoll.collection_runs r
                where r.id = run_id and r.dataset = 'live' and r.platform = 'youtube' and r.status = 'running'
                  and (r.source = 'most_popular' or
                       (r.source = 'category_top' and r.access_scope = 'public' and keyword_rank <= 100))));
    end if;
end;
$keywords$;
do $briefings$
begin
    if to_regprocedure('everycoll.prepare_daily_briefings(timestamptz)') is not null then
        grant execute on function everycoll.tracked_searches(text[]),everycoll.prepare_daily_briefings(timestamptz) to everycoll_worker;
        grant insert on everycoll.tracked_keyword_scores to everycoll_worker;
        create policy collector_insert on everycoll.tracked_keyword_scores for insert to everycoll_worker
            with check(exists(select 1 from everycoll.collection_runs r where r.id=run_id and r.dataset='live' and r.platform='youtube'
                and r.source='tracked_keyword_score' and r.access_scope='owner' and r.status='running'));
    end if;
end;
$briefings$;
commit;
