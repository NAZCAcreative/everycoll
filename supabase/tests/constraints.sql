-- Checks use a fresh synthetic run and remove only that run in this transaction.
do $checks$
declare
    probe uuid;
begin
    insert into everycoll.collection_runs
        (dataset, platform, source, api_version, access_scope, scope_key, reporting_window,
         scheduled_for, observed_at, status, expires_at)
    values ('test', 'threads', 'keyword_search', 'v1.0', 'public', 'constraint-' || gen_random_uuid(),
            'snapshot', now(), now(), 'succeeded', now() + interval '1 day')
    returning id into probe;

    begin
        update everycoll.collection_runs set country_code = 'KR' where id = probe;
        raise exception 'Unscoped Threads search accepted a chart country';
    exception when check_violation then null;
    end;
    begin
        update everycoll.collection_runs set source = 'post_insights' where id = probe;
        raise exception 'Owner insights accepted public scope';
    exception when check_violation then null;
    end;
    begin
        update everycoll.collection_runs set access_scope = 'owner', dashboard_allowed = true where id = probe;
        raise exception 'Owner observations were marked eligible for the public dashboard';
    exception when check_violation then null;
    end;
    begin
        update everycoll.collection_runs set platform = 'youtube', source = 'most_popular',
            expires_at = now() + interval '31 days' where id = probe;
        raise exception 'Public YouTube snapshot exceeded retention limit';
    exception when check_violation then null;
    end;

    insert into everycoll.items (run_id, item_key, kind) values (probe, 'sample', 'post');
    begin
        insert into everycoll.explanations (run_id, item_key, locale, summary, evidence_status)
        values (probe, 'sample', 'ko', 'Fixture without a source', 'sourced');
        raise exception 'A sourced explanation was accepted without evidence';
    exception when check_violation then null;
    end;
    insert into everycoll.api_responses (run_id, response_key, endpoint, fetched_at, http_status, payload)
        values (probe, 'page1', '/keyword_search', now(), 200, '{"data":[]}');
    delete from everycoll.collection_runs where id = probe;
    if exists (select 1 from everycoll.api_responses where run_id = probe) or
       exists (select 1 from everycoll.items where run_id = probe) then
        raise exception 'Deleting the test run left source data behind';
    end if;
end;
$checks$;
