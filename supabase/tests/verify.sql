-- Run as the migration owner in the Supabase SQL Editor.
with fixture as (
    select * from everycoll.collection_runs
    where dataset = 'test' and scope_key like 'db-smoke-v1:%'
      and scheduled_for = timestamptz '2026-11-27 09:00:00+09'
), sample_items as (
    select i.*, r.platform, r.access_scope, r.country_code
    from everycoll.items i join fixture r on r.id = i.run_id
), sample_metrics as (
    select m.*, i.platform, i.access_scope, i.country_code, i.external_id
    from everycoll.metrics m join sample_items i using (run_id, item_key)
), totals as (
    select (select count(*) from fixture) as runs,
           (select count(distinct platform) from fixture) as platforms,
           (select count(*) from everycoll.api_responses a join fixture r on r.id = a.run_id) as responses,
           (select count(*) from sample_items) as items,
           (select count(*) from everycoll.item_links l join fixture r on r.id = l.run_id) as links,
           (select count(*) from sample_metrics) as metrics,
           (select count(*) from everycoll.explanations e join fixture r on r.id = e.run_id) as explanations
), checks as (
    select
        (select count(*) = 6 from pg_catalog.pg_class
         where relnamespace = 'everycoll'::regnamespace and relkind = 'r' and relrowsecurity) as six_rls_tables,
        not has_schema_privilege('anon', 'everycoll', 'USAGE') and
            not has_schema_privilege('authenticated', 'everycoll', 'USAGE') as client_roles_private,
        (select count(*) = 1 from sample_items
         where platform = 'threads' and access_scope = 'public' and country_code is null
           and author_external_id is null and external_id = '18900000000000001') as threads_public_id_only,
        exists (select 1 from sample_items where platform = 'threads' and country_code = 'US'
                and external_id = '18900000000000077' and position_basis = 'response_order') as threads_us_topic,
        exists (select 1 from fixture r where r.platform = 'threads' and r.country_code = 'KR'
                and r.status = 'unsupported' and r.observed_at is null
                and not exists (select 1 from everycoll.items i where i.run_id = r.id)) as threads_kr_unsupported,
        not exists (select 1 from fixture where dashboard_allowed) as fixtures_private,
        not exists (select 1 from sample_metrics
                    where platform = 'threads' and access_scope = 'public') as threads_public_metrics_missing,
        (select value from sample_metrics where platform = 'threads' and access_scope = 'owner'
         and metric_name = 'views') as threads_owner_views,
        (select value from sample_metrics where platform = 'threads' and access_scope = 'owner'
         and metric_name = 'quotes') as threads_owner_quotes,
        (select count(distinct country_code) = 2 and min(value) = 12500 and max(value) = 12500
         from sample_metrics where platform = 'youtube' and external_id = 'DEMOvid0001'
         and metric_name = 'statistics.viewCount' and metric_scope = 'object_total') as youtube_global_views,
        (select count(*) = 1 from sample_items
         where platform = 'x' and kind = 'post' and author_external_id = '9007199254740993001') as long_id_preserved,
        not exists (select 1 from everycoll.live_rankings
                    where title in ('#에브리콜데모', '#everycolldemo', 'Everycoll Demo Game', 'Everycoll Demo Launch')) as fixtures_hidden
)
select totals.*, checks.*,
       (runs, platforms, responses, items, links, metrics, explanations) = (8, 4, 10, 12, 5, 14, 3)
       and six_rls_tables and client_roles_private and threads_public_id_only and threads_public_metrics_missing
       and threads_us_topic and threads_kr_unsupported and fixtures_private
       and threads_owner_views = 4321 and threads_owner_quotes = 0 and youtube_global_views
       and long_id_preserved and fixtures_hidden as passed
from totals cross join checks;
