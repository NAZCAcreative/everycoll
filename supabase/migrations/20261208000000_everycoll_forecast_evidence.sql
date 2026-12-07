begin;

-- A saved prediction is attributable to specific public charts. Older rows lack
-- these references and are never shown or counted. Replays use the surviving charts.
create table everycoll.keyword_forecast_editions (
    country_code text not null,
    target_day date not null,
    method text not null check (method in ('prospective','backtest')),
    made_at timestamptz not null,
    base_run uuid not null references everycoll.collection_runs on delete cascade,
    previous_run uuid references everycoll.collection_runs on delete cascade,
    earlier_run uuid references everycoll.collection_runs on delete cascade,
    actual_run uuid references everycoll.collection_runs on delete cascade,
    baseline text[] not null,
    primary key (country_code,target_day)
);
alter table everycoll.keyword_forecast_editions enable row level security;
alter table everycoll.keyword_forecasts add foreign key (country_code,target_day)
    references everycoll.keyword_forecast_editions on delete cascade not valid;
alter table everycoll.keyword_forecast_scores add foreign key (country_code,target_day)
    references everycoll.keyword_forecast_editions on delete cascade not valid;
alter table everycoll.keyword_forecast_scores
    add column baseline_hits integer,
    add column baseline_size integer,
    add column new_hits integer,
    add column new_total integer,
    add column new_predicted integer;

create view everycoll.forecast_public_runs as
    select r.id,r.country_code,(r.scheduled_for at time zone 'Asia/Seoul')::date as day,r.observed_at
    from everycoll.collection_runs r
    join everycoll.collection_countries c on c.code=r.country_code and c.enabled
    where r.dataset='live' and r.platform='youtube' and r.source='most_popular' and r.status='succeeded'
        and r.access_scope='public' and r.dashboard_allowed and r.expires_at>now() and r.observed_at<=now()
        and exists (select 1 from everycoll.youtube_keywords k where k.run_id=r.id and k.keyword_rank=1);

create or replace function everycoll.keyword_days() returns table(run_id uuid,country_code text,day date)
language sql stable set search_path='' as $$
    select distinct on (r.country_code,r.day) r.id,r.country_code,r.day
    from everycoll.forecast_public_runs r order by r.country_code,r.day,r.observed_at desc,r.id;
$$;

-- Recheck permissions and expiry at read time, including both lookback charts
-- and the result chart. A revoked input can affect the order even if its term
-- did not appear in the final twenty.
create view everycoll.forecast_visible_editions as
    select e.* from everycoll.keyword_forecast_editions e
    where not exists (select from unnest(array[e.base_run,e.previous_run,e.earlier_run,e.actual_run]) source(id)
        where source.id is not null and not exists (select from everycoll.forecast_public_runs r where r.id=source.id));

create or replace function everycoll.keyword_forecast_refresh() returns void
language plpgsql security definer set search_path='' as $$
declare
    chart record;
    outcome record;
    issued timestamptz;
    cutoff timestamptz;
    previous uuid;
    earlier uuid;
    base uuid;
    baseline text[];
begin
    if not pg_try_advisory_xact_lock(hashtextextended('everycoll:keyword-forecast',0)) then return; end if;
    for chart in
        select distinct r.country_code,r.day from everycoll.forecast_public_runs r
        where r.day<=(now() at time zone 'Asia/Seoul')::date and not exists (
            select from everycoll.keyword_forecast_editions e where e.country_code=r.country_code and e.target_day=r.day+1)
    loop
        issued := clock_timestamp();
        -- Use only input observations that existed before the target observation in a replay.
        select min(r.observed_at) into cutoff from everycoll.forecast_public_runs r
            where r.country_code=chart.country_code and r.day=chart.day+1;
        if cutoff is null and chart.day<>(issued at time zone 'Asia/Seoul')::date then continue; end if;
        select r.id into base from everycoll.forecast_public_runs r where r.country_code=chart.country_code
            and r.day=chart.day and (cutoff is null or r.observed_at<cutoff)
            order by r.observed_at desc,r.id limit 1;
        if base is null then continue; end if;
        select r.id into previous from everycoll.forecast_public_runs r where r.country_code=chart.country_code
            and r.day=chart.day-1 and (cutoff is null or r.observed_at<cutoff)
            order by r.observed_at desc,r.id limit 1;
        select r.id into earlier from everycoll.forecast_public_runs r where r.country_code=chart.country_code
            and r.day=chart.day-2 and (cutoff is null or r.observed_at<cutoff)
            order by r.observed_at desc,r.id limit 1;
        select array_agg(k.term order by k.keyword_rank) into baseline from everycoll.youtube_keywords k
            where k.run_id=base and k.keyword_rank<=20;
        -- Replace only the legacy edition being rebuilt, inside the same transaction.
        delete from everycoll.keyword_forecasts f where f.country_code=chart.country_code and f.target_day=chart.day+1;
        delete from everycoll.keyword_forecast_scores s where s.country_code=chart.country_code and s.target_day=chart.day+1;
        insert into everycoll.keyword_forecast_editions(country_code,target_day,method,made_at,base_run,previous_run,earlier_run,baseline)
        values (chart.country_code,chart.day+1,case when cutoff is null then 'prospective' else 'backtest' end,
            issued,base,previous,earlier,baseline);
        insert into everycoll.keyword_forecasts(country_code,target_day,position,term,today_rank,previous_rank,made_at)
        select chart.country_code,chart.day+1,row_number() over(order by model_score,k.keyword_rank),k.term,
            k.keyword_rank,k.previous_rank,issued
        from (select b.term,b.keyword_rank,p.keyword_rank as previous_rank,
                b.keyword_rank-3*(coalesce(p.keyword_rank,999)<=20)::integer
                    -3*(coalesce(e.keyword_rank,999)<=20)::integer as model_score
            from everycoll.youtube_keywords b
            left join everycoll.youtube_keywords p on p.run_id=previous and p.term=b.term
            left join everycoll.youtube_keywords e on e.run_id=earlier and e.term=b.term
            where b.run_id=base and b.keyword_rank<=60) k
        order by model_score,k.keyword_rank limit 20;
    end loop;

    for outcome in
        select e.country_code,e.target_day,e.made_at,e.baseline,r.id as actual,r.observed_at
        from everycoll.forecast_visible_editions e cross join lateral (
            select a.id,a.observed_at from everycoll.forecast_public_runs a
            where a.country_code=e.country_code and a.day=e.target_day order by a.observed_at,a.id limit 1
        ) r where e.actual_run is null
    loop
        -- Late-imported target charts may already have been observed when the forecast was written.
        update everycoll.keyword_forecast_editions e set actual_run=outcome.actual,
            method=case when outcome.observed_at<=e.made_at then 'backtest' else e.method end
        where e.country_code=outcome.country_code and e.target_day=outcome.target_day;
        update everycoll.keyword_forecasts f set actual_rank=(select a.keyword_rank from everycoll.youtube_keywords a
            where a.run_id=outcome.actual and a.term=f.term)
        where f.country_code=outcome.country_code and f.target_day=outcome.target_day;
        insert into everycoll.keyword_forecast_scores(country_code,target_day,size,hits,hits50,baseline_hits,
            baseline_size,new_hits,new_total,new_predicted)
        select outcome.country_code,outcome.target_day,count(*),count(*) filter(where f.actual_rank<=20),
            count(*) filter(where f.actual_rank<=50),
            (select count(*) from everycoll.youtube_keywords a where a.run_id=outcome.actual
                and a.keyword_rank<=20 and a.term=any(outcome.baseline)),cardinality(outcome.baseline),
            count(*) filter(where f.actual_rank<=20 and f.today_rank>20),
            (select count(*) from everycoll.youtube_keywords a where a.run_id=outcome.actual
                and a.keyword_rank<=20 and not (a.term=any(outcome.baseline))),count(*) filter(where f.today_rank>20)
        from everycoll.keyword_forecasts f where f.country_code=outcome.country_code and f.target_day=outcome.target_day;
    end loop;
    -- Rows recorded before provenance was introduced retain their original retention limit.
    delete from everycoll.keyword_forecasts where target_day<(now() at time zone 'Asia/Seoul')::date-90;
    delete from everycoll.keyword_forecast_scores where target_day<(now() at time zone 'Asia/Seoul')::date-90;
end $$;

create view everycoll.forecast_results as
    select e.country_code as code,e.target_day as day,e.method,s.size,s.hits,s.hits50,
        s.baseline_size as "baselineSize",s.baseline_hits as "baselineHits",s.new_hits as "newHits",
        s.new_total as "newTotal",s.new_predicted as "newPredicted"
    from everycoll.forecast_visible_editions e join everycoll.keyword_forecast_scores s using(country_code,target_day)
    where e.actual_run is not null;

create view everycoll.forecast_totals as
    select code,day,method,count(distinct day) as days,count(*) as "countryDays",sum(size) as size,sum(hits) as hits,
        sum(hits50) as hits50,sum("baselineSize") as "baselineSize",sum("baselineHits") as "baselineHits",
        sum("newHits") as "newHits",sum("newTotal") as "newTotal",sum("newPredicted") as "newPredicted"
    from everycoll.forecast_results where day>(now() at time zone 'Asia/Seoul')::date-30
    group by method,grouping sets ((code),(day),());

create function everycoll.keyword_forecast_report(wanted text,requested date) returns jsonb
language sql stable set search_path='' as $$
    with chosen as (select e.* from everycoll.forecast_visible_editions e where e.country_code=wanted
        and (requested is null or e.target_day=requested) order by e.target_day desc limit 1)
    select jsonb_build_object('country',wanted,'targetDay',e.target_day,'baseDay',e.target_day-1,'method',e.method,
        'madeAt',e.made_at,'terms',(select coalesce(jsonb_agg(jsonb_build_object('position',f.position,'term',f.term,
            'todayRank',f.today_rank,'previousRank',f.previous_rank,'actualRank',f.actual_rank) order by f.position),'[]'::jsonb)
            from everycoll.keyword_forecasts f where f.country_code=wanted and f.target_day=e.target_day),
        'score',(select to_jsonb(s)-'code'-'day' from everycoll.forecast_results s where s.code=wanted and s.day=e.target_day),
        'history',(select coalesce(jsonb_agg(to_jsonb(s)-'code' order by s.day),'[]'::jsonb)
            from everycoll.forecast_results s where s.code=wanted and s.day>(now() at time zone 'Asia/Seoul')::date-30),
        'overall',(select jsonb_object_agg(m.method,coalesce(to_jsonb(t)-'code'-'day'-'method',
                '{"days":0,"countryDays":0,"size":0,"hits":0,"hits50":0,"baselineHits":0,"baselineSize":0,"newHits":0,"newTotal":0,"newPredicted":0}'::jsonb))
            from (values ('prospective'),('backtest')) m(method) left join everycoll.forecast_totals t
                on t.method=m.method and t.code is null and t.day is null))
    from (values (1)) anchor(n) left join chosen e on true;
$$;

revoke all on everycoll.keyword_forecast_editions,everycoll.forecast_public_runs,everycoll.forecast_visible_editions,
    everycoll.forecast_results,everycoll.forecast_totals from public,anon,authenticated;
revoke all on function everycoll.keyword_forecast_report(text,date) from public,anon,authenticated;

create or replace function everycoll.collection_access(action text, token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor everycoll.accounts%rowtype;
    wanted boolean;
    changed integer := 0;
begin
    if action = 'countries' then
        return jsonb_build_object('countries', (select coalesce(jsonb_agg(jsonb_build_object(
            'code', code, 'enabled', enabled, 'updatedAt', updated_at) order by code), '[]'::jsonb)
            from everycoll.collection_countries));
    end if;
    if action = 'notice' then
        return (select jsonb_build_object('enabled', enabled, 'level', level, 'message', message, 'updatedAt', updated_at)
            from everycoll.site_notice);
    end if;
    if action in ('forecast_report','forecast') then
        return everycoll.keyword_forecast_report(p->>'country',(p->>'day')::date);
    end if;
    select a.* into actor from everycoll.account_sessions s join everycoll.accounts a on a.id=s.account_id
    where s.token_hash=token and s.expires_at > now() and a.is_admin;
    if not found then return '{"error":"forbidden"}'::jsonb; end if;
    if p->>'actor' is distinct from actor.id::text then return '{"error":"different_account"}'::jsonb; end if;
    if action = 'set_country' then
        wanted := (p->>'enabled')::boolean;
        if wanted is null then return '{"error":"invalid_request"}'::jsonb; end if;
        -- Concurrent changes take the same rows in one order.
        perform 1 from everycoll.collection_countries order by code for update;
        if not exists (select 1 from everycoll.collection_countries where code = p->>'code') then
            return '{"error":"missing"}'::jsonb;
        end if;
        if not wanted and not exists (select 1 from everycoll.collection_countries
            where enabled and code <> p->>'code') then
            return '{"error":"protected"}'::jsonb;
        end if;
        update everycoll.collection_countries set enabled = wanted, updated_at = now()
        where code = p->>'code' and enabled is distinct from wanted;
        get diagnostics changed = row_count;
        if changed > 0 then
            insert into everycoll.admin_events(actor, actor_name, action, target)
            values (actor.id, actor.username, case when wanted then 'country_resume' else 'country_pause' end, p->>'code');
        end if;
        return jsonb_build_object('changed', changed);
    end if;
    raise exception 'Unknown collection action';
end $$;

create or replace function everycoll.admin_access(action text, token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor everycoll.accounts%rowtype;
    target everycoll.accounts%rowtype;
    term text := nullif(btrim(p->>'search'), '');
    page_size integer := least(greatest(coalesce((p->>'limit')::integer, 50), 1), 100);
    skipped integer := greatest(coalesce((p->>'offset')::integer, 0), 0);
    changed integer := 0;
    result jsonb;
    today date := (now() at time zone 'Asia/Seoul')::date;
begin
    select a.* into actor from everycoll.account_sessions s join everycoll.accounts a on a.id=s.account_id
    where s.token_hash=token and s.expires_at > now() and a.is_admin;
    if not found then return '{"error":"forbidden"}'::jsonb; end if;
    if p->>'actor' is distinct from actor.id::text then return '{"error":"different_account"}'::jsonb; end if;

    if action = 'overview' then
        return jsonb_build_object(
            'members', (select count(*) from everycoll.accounts),
            'newMembers', (select count(*) from everycoll.accounts where created_at > now() - interval '7 days'),
            'recentMembers', (select count(distinct account_id) from everycoll.account_sessions
                where expires_at > now() + interval '23 days'),
            'sessions', (select count(*) from everycoll.account_sessions where expires_at > now()),
            'admins', (select count(*) from everycoll.accounts where is_admin),
            'blocked', (select count(*) from everycoll.accounts where blocked),
            'candidates', (select count(*) from everycoll.account_candidates),
            'subscriptions', (select count(*) from everycoll.briefing_signups),
            'runs', (select coalesce(jsonb_object_agg(status, total), '{}'::jsonb) from (
                select status, count(*) as total from everycoll.collection_runs
                where dataset = 'live' and scheduled_for > now() - interval '24 hours' group by status) counts),
            'failures', (select coalesce(jsonb_agg(jsonb_build_object('platform',platform,'source',source,
                    'country',country_code,'scheduledFor',scheduled_for,'error',error_code)
                    order by scheduled_for desc, platform, source, country_code), '[]'::jsonb) from (
                select platform, source, country_code, scheduled_for, error_code from everycoll.collection_runs
                where dataset = 'live' and status = 'failed' and scheduled_for > now() - interval '3 days'
                order by scheduled_for desc limit 20) failed),
            'retry', (select jsonb_build_object('status', r.status, 'requestedAt', r.requested_at, 'startedAt', r.started_at,
                    'finishedAt', r.finished_at, 'result', r.result)
                from everycoll.collection_requests r order by r.id desc limit 1),
            'notice', (select jsonb_build_object('enabled', enabled, 'level', level, 'message', message, 'updatedAt', updated_at)
                from everycoll.site_notice));
    elsif action = 'system' then
        return jsonb_build_object(
            'database', jsonb_build_object('bytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
                'tables', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'bytes', bytes, 'rows', estimate)
                        order by bytes desc, name), '[]'::jsonb) from (
                    select c.relname as name, pg_catalog.pg_total_relation_size(c.oid) as bytes,
                        greatest(c.reltuples, 0)::bigint as estimate
                    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
                    where n.nspname = 'everycoll' and c.relkind = 'r'
                    order by pg_catalog.pg_total_relation_size(c.oid) desc, c.relname limit 10) sized),
                -- Stored source responses are most of a country's footprint.
                'countries', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'bytes', bytes, 'runs', runs)
                        order by bytes desc, code), '[]'::jsonb) from (
                    select r.country_code as code, sum(pg_catalog.pg_column_size(a.payload)) as bytes, count(distinct r.id) as runs
                    from everycoll.collection_runs r join everycoll.api_responses a on a.run_id = r.id
                    where r.country_code is not null group by r.country_code) stored)),
            -- A search costs 100 units and every other read 1; YouTube counts a day in Pacific time.
            'quota', jsonb_build_object('day', (now() at time zone 'America/Los_Angeles')::date,
                'days', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'units', units, 'calls', calls,
                        'searches', searches) order by day desc), '[]'::jsonb) from (
                    select (a.fetched_at at time zone 'America/Los_Angeles')::date as day,
                        sum(case when a.endpoint = '/youtube/v3/search' then 100 else 1 end) as units, count(*) as calls,
                        count(*) filter (where a.endpoint = '/youtube/v3/search') as searches
                    from everycoll.api_responses a
                    where a.endpoint like '/youtube/v3/%' and a.fetched_at > now() - interval '7 days'
                    group by 1) used)),
            'events', (select coalesce(jsonb_agg(jsonb_build_object('at', at, 'actor', actor_name, 'action', e.action,
                    'target', e.target, 'detail', detail) order by id desc), '[]'::jsonb) from (
                select * from everycoll.admin_events order by id desc limit 50) e));
    elsif action in ('stats_report','stats') then
        return jsonb_build_object('today', today,
            'signups', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'count', total) order by day), '[]'::jsonb) from (
                select (created_at at time zone 'Asia/Seoul')::date as day, count(*) as total from everycoll.accounts
                where created_at > now() - interval '31 days' group by 1) joined where day > today - 30),
            'logins', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'count', total) order by day), '[]'::jsonb) from (
                select day, count(*) as total from everycoll.login_days where day > today - 30 group by day) seen),
            'interests', jsonb_build_object(
                'members', (select count(*) from everycoll.accounts where interests is not null),
                'countries', (select coalesce(jsonb_agg(jsonb_build_object('code', value, 'count', total) order by total desc, value), '[]'::jsonb)
                    from (select v.value, count(*) as total from everycoll.accounts a
                        cross join lateral jsonb_array_elements_text(a.interests->'countries') v(value)
                        where a.interests is not null group by v.value) picked),
                'topics', (select coalesce(jsonb_agg(jsonb_build_object('id', value, 'count', total) order by total desc, value), '[]'::jsonb)
                    from (select v.value, count(*) as total from everycoll.accounts a
                        cross join lateral jsonb_array_elements_text(a.interests->'topics') v(value)
                        where a.interests is not null group by v.value) picked),
                'terms', (select coalesce(jsonb_agg(jsonb_build_object('term', value, 'count', total) order by total desc, value), '[]'::jsonb)
                    from (select lower(v.value) as value, count(*) as total from everycoll.accounts a
                        cross join lateral jsonb_array_elements_text(a.interests->'terms') v(value)
                        where a.interests is not null group by 1 order by 2 desc, 1 limit 15) picked)),
            'candidates', (select coalesce(jsonb_agg(jsonb_build_object('videoId', video_id, 'count', total, 'title',
                    (select i.title from everycoll.items i where i.kind = 'video' and i.external_id = saved.video_id limit 1))
                    order by total desc, video_id), '[]'::jsonb) from (
                select video_id, count(*) as total from everycoll.account_candidates
                group by video_id order by 2 desc, 1 limit 10) saved),
            'forecast', jsonb_build_object(
                'countries',(select coalesce(jsonb_agg(to_jsonb(t)-'day' order by t.code,t.method),'[]'::jsonb)
                    from everycoll.forecast_totals t where t.code is not null),
                'days',(select coalesce(jsonb_agg(to_jsonb(t)-'code' order by t.day,t.method),'[]'::jsonb)
                    from everycoll.forecast_totals t where t.day is not null)));
    elsif action = 'set_notice' then
        if coalesce(p->>'level', '') not in ('info','warn') or (p->>'enabled')::boolean is null
            or char_length(coalesce(btrim(p->>'message'), '')) > 300
            or ((p->>'enabled')::boolean and coalesce(btrim(p->>'message'), '') = '') then
            return '{"error":"invalid_request"}'::jsonb;
        end if;
        update everycoll.site_notice set enabled = (p->>'enabled')::boolean, level = p->>'level',
            message = btrim(p->>'message'), updated_at = now();
        insert into everycoll.admin_events(actor, actor_name, action, detail)
        values (actor.id, actor.username, case when (p->>'enabled')::boolean then 'notice_on' else 'notice_off' end,
            jsonb_build_object('message', btrim(p->>'message')));
        return '{"changed":1}'::jsonb;
    elsif action = 'retry' then
        -- One request at a time; the collector re-runs every failed job of the current schedule.
        if exists (select 1 from everycoll.collection_requests
            where status in ('pending','started') and requested_at > now() - interval '6 hours') then
            return '{"error":"busy"}'::jsonb;
        end if;
        insert into everycoll.collection_requests(requested_by) values (actor.id);
        insert into everycoll.admin_events(actor, actor_name, action) values (actor.id, actor.username, 'collection_retry');
        return '{"changed":1}'::jsonb;
    elsif action = 'members' then
        select jsonb_build_object('total', (select count(*) from everycoll.accounts a
                where term is null or position(term in a.username) > 0 or a.id::text = term),
            'members', coalesce(jsonb_agg(entry order by created_at desc, id), '[]'::jsonb)) into result
        from (
            select a.created_at, a.id, jsonb_build_object('id',a.id,'username',a.username,'createdAt',a.created_at,
                'admin',a.is_admin,'blocked',a.blocked,'google',a.google_subject is not null,
                'sessions',(select count(*) from everycoll.account_sessions s where s.account_id=a.id and s.expires_at > now()),
                'lastLogin',(select max(s.expires_at) - interval '30 days' from everycoll.account_sessions s
                    where s.account_id=a.id and s.expires_at > now()),
                'candidates',(select count(*) from everycoll.account_candidates c where c.account_id=a.id),
                'briefingCountry',(select b.country_code from everycoll.briefing_signups b
                    where b.manage_hash=a.briefing_handle)) as entry
            from everycoll.accounts a
            where term is null or position(term in a.username) > 0 or a.id::text = term
            order by a.created_at desc, a.id limit page_size offset skipped
        ) listed;
        return result;
    elsif action in ('block','unblock','sign_out') then
        select * into target from everycoll.accounts where id::text = p->>'id' for update;
        if not found then return '{"error":"missing"}'::jsonb; end if;
        -- Administrators keep their access; it follows the backend's list instead.
        if target.id = actor.id or target.is_admin then return '{"error":"protected"}'::jsonb; end if;
        if action = 'unblock' then
            update everycoll.accounts set blocked = false where id = target.id and blocked;
            get diagnostics changed = row_count;
        else
            if action = 'block' then
                update everycoll.accounts set blocked = true where id = target.id and not blocked;
                get diagnostics changed = row_count;
            end if;
            delete from everycoll.account_sessions where account_id = target.id;
            if action = 'sign_out' then get diagnostics changed = row_count; end if;
        end if;
        if changed > 0 then
            insert into everycoll.admin_events(actor, actor_name, action, target)
            values (actor.id, actor.username, 'member_' || action, target.username);
        end if;
        return jsonb_build_object('changed', changed);
    end if;
    raise exception 'Unknown admin action';
end $$;

commit;
