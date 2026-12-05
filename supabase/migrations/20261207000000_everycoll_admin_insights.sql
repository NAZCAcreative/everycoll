begin;

-- What an administrator changed, and when. Names are copied so the record
-- stays readable after an account is removed.
create table if not exists everycoll.admin_events (
    id bigint generated always as identity primary key,
    at timestamptz not null default now(),
    actor uuid,
    actor_name text not null,
    action text not null,
    target text,
    detail jsonb
);
-- One row per member and Korean day they signed in; sessions alone keep only the latest sign-in.
create table if not exists everycoll.login_days (
    day date not null,
    account_id uuid not null references everycoll.accounts on delete cascade,
    primary key (day, account_id)
);
-- The single notice shown at the top of every member page.
create table if not exists everycoll.site_notice (
    only_row boolean primary key default true check (only_row),
    enabled boolean not null default false,
    level text not null default 'info' check (level in ('info','warn')),
    message text not null default '' check (char_length(message) <= 300),
    updated_at timestamptz not null default now()
);
insert into everycoll.site_notice default values on conflict do nothing;
-- An administrator asks for the failed collections of the current schedule to
-- run again; the collector takes the request at its next check.
create table if not exists everycoll.collection_requests (
    id bigint generated always as identity primary key,
    requested_at timestamptz not null default now(),
    requested_by uuid,
    status text not null default 'pending' check (status in ('pending','started','done')),
    started_at timestamptz,
    finished_at timestamptz,
    result jsonb
);
-- The keywords expected to lead a country's chart on a day, written from the
-- days before it, and how each one actually ranked once that day was collected.
create table if not exists everycoll.keyword_forecasts (
    country_code text not null,
    target_day date not null,
    position integer not null check (position between 1 and 20),
    term text not null,
    today_rank integer not null,
    previous_rank integer,
    actual_rank integer,
    made_at timestamptz not null default now(),
    primary key (country_code, target_day, position)
);
create table if not exists everycoll.keyword_forecast_scores (
    country_code text not null,
    target_day date not null,
    size integer not null,
    hits integer not null,
    hits50 integer not null,
    scored_at timestamptz not null default now(),
    primary key (country_code, target_day)
);
alter table everycoll.admin_events enable row level security;
alter table everycoll.login_days enable row level security;
alter table everycoll.site_notice enable row level security;
alter table everycoll.collection_requests enable row level security;
alter table everycoll.keyword_forecasts enable row level security;
alter table everycoll.keyword_forecast_scores enable row level security;
revoke all on everycoll.admin_events, everycoll.login_days, everycoll.site_notice, everycoll.collection_requests,
    everycoll.keyword_forecasts, everycoll.keyword_forecast_scores from public, anon, authenticated;

create or replace function everycoll.note_login() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
    insert into everycoll.login_days values ((now() at time zone 'Asia/Seoul')::date, new.account_id) on conflict do nothing;
    return new;
end $$;
drop trigger if exists note_login on everycoll.account_sessions;
create trigger note_login after insert on everycoll.account_sessions
    for each row execute function everycoll.note_login();
-- Sessions last 30 days, so each live one dates its sign-in.
insert into everycoll.login_days
select ((expires_at - interval '30 days') at time zone 'Asia/Seoul')::date, account_id
from everycoll.account_sessions where expires_at > now() on conflict do nothing;

-- The newest national chart with keywords for each country and Korean day.
create or replace function everycoll.keyword_days() returns table(run_id uuid, country_code text, day date)
language sql stable set search_path = '' as $$
    select distinct on (c.country_code, c.day) c.id, c.country_code, c.day from (
        select r.id, r.country_code, (r.scheduled_for at time zone 'Asia/Seoul')::date as day, r.observed_at
        from everycoll.collection_runs r
        where r.dataset = 'live' and r.platform = 'youtube' and r.source = 'most_popular' and r.status = 'succeeded'
          and r.country_code is not null and r.expires_at > now()
          and exists (select 1 from everycoll.youtube_keywords k where k.run_id = r.id and k.keyword_rank = 1)
    ) c order by c.country_code, c.day, c.observed_at desc, c.id;
$$;

-- Keyword ranks move like a random walk from day to day: on the stored days,
-- keeping today's order predicted tomorrow's top 20 better than following a
-- rise or fall. The forecast is therefore today's order, with a keyword that
-- was also in the top 20 on the two days before placed slightly ahead.
create or replace function everycoll.keyword_forecast_refresh() returns void
language plpgsql security definer set search_path = '' as $$
declare
    entry record;
    previous uuid;
    earlier uuid;
begin
    if not pg_try_advisory_xact_lock(hashtextextended('everycoll:keyword-forecast', 0)) then return; end if;
    for entry in select d.* from everycoll.keyword_days() d where not exists (
        select 1 from everycoll.keyword_forecasts f where f.country_code = d.country_code and f.target_day = d.day + 1)
    loop
        select d.run_id into previous from everycoll.keyword_days() d where d.country_code = entry.country_code and d.day = entry.day - 1;
        select d.run_id into earlier from everycoll.keyword_days() d where d.country_code = entry.country_code and d.day = entry.day - 2;
        insert into everycoll.keyword_forecasts(country_code, target_day, position, term, today_rank, previous_rank)
        select entry.country_code, entry.day + 1, row_number() over (order by s.score, s.keyword_rank), s.term, s.keyword_rank, s.before
        from (
            select k.term, k.keyword_rank, p.keyword_rank as before,
                k.keyword_rank - 3 * (coalesce(p.keyword_rank, 999) <= 20)::integer
                    - 3 * (coalesce(e.keyword_rank, 999) <= 20)::integer as score
            from everycoll.youtube_keywords k
            left join everycoll.youtube_keywords p on p.run_id = previous and p.term = k.term
            left join everycoll.youtube_keywords e on e.run_id = earlier and e.term = k.term
            where k.run_id = entry.run_id and k.keyword_rank <= 60
        ) s order by s.score, s.keyword_rank limit 20
        on conflict do nothing;
    end loop;
    for entry in select f.country_code, f.target_day, d.run_id
        from (select distinct country_code, target_day from everycoll.keyword_forecasts) f
        join everycoll.keyword_days() d on d.country_code = f.country_code and d.day = f.target_day
        where not exists (select 1 from everycoll.keyword_forecast_scores s
            where s.country_code = f.country_code and s.target_day = f.target_day)
    loop
        update everycoll.keyword_forecasts f set actual_rank = (select k.keyword_rank from everycoll.youtube_keywords k
            where k.run_id = entry.run_id and k.term = f.term)
        where f.country_code = entry.country_code and f.target_day = entry.target_day;
        insert into everycoll.keyword_forecast_scores(country_code, target_day, size, hits, hits50)
        select entry.country_code, entry.target_day, count(*), count(*) filter (where actual_rank <= 20),
            count(*) filter (where actual_rank <= 50)
        from everycoll.keyword_forecasts f where f.country_code = entry.country_code and f.target_day = entry.target_day
        on conflict do nothing;
    end loop;
    delete from everycoll.keyword_forecasts where target_day < (now() at time zone 'Asia/Seoul')::date - 90;
    delete from everycoll.keyword_forecast_scores where target_day < (now() at time zone 'Asia/Seoul')::date - 90;
end $$;

-- The collector's side of a re-run request.
create or replace function everycoll.collection_request(action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare taken bigint;
begin
    if action = 'take' then
        update everycoll.collection_requests set status = 'done', finished_at = now(), result = '{"expired":true}'::jsonb
        where status in ('pending','started') and requested_at < now() - interval '6 hours';
        update everycoll.collection_requests set status = 'started', started_at = now()
        where id = (select id from everycoll.collection_requests where status = 'pending' order by id limit 1 for update skip locked)
        returning id into taken;
        return jsonb_build_object('id', taken);
    elsif action = 'finish' then
        update everycoll.collection_requests set status = 'done', finished_at = now(), result = p->'result'
        where id = (p->>'id')::bigint and status = 'started';
        return '{}'::jsonb;
    end if;
    raise exception 'Unknown request action';
end $$;

create or replace function everycoll.collection_access(action text, token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor everycoll.accounts%rowtype;
    wanted boolean;
    changed integer := 0;
    target date;
    today date := (now() at time zone 'Asia/Seoul')::date;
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
    -- Tomorrow's expected keywords for one country, or an earlier forecast with its outcome.
    if action = 'forecast' then
        perform everycoll.keyword_forecast_refresh();
        select max(f.target_day) into target from everycoll.keyword_forecasts f
        where f.country_code = p->>'country' and (p->>'day' is null or f.target_day = (p->>'day')::date);
        return jsonb_build_object('country', p->>'country', 'targetDay', target, 'baseDay', target - 1,
            'terms', (select coalesce(jsonb_agg(jsonb_build_object('position', f.position, 'term', f.term,
                    'todayRank', f.today_rank, 'previousRank', f.previous_rank, 'actualRank', f.actual_rank) order by f.position), '[]'::jsonb)
                from everycoll.keyword_forecasts f where f.country_code = p->>'country' and f.target_day = target),
            'score', (select jsonb_build_object('size', s.size, 'hits', s.hits, 'hits50', s.hits50)
                from everycoll.keyword_forecast_scores s where s.country_code = p->>'country' and s.target_day = target),
            'history', (select coalesce(jsonb_agg(jsonb_build_object('day', s.target_day, 'size', s.size, 'hits', s.hits,
                    'hits50', s.hits50) order by s.target_day), '[]'::jsonb)
                from everycoll.keyword_forecast_scores s where s.country_code = p->>'country' and s.target_day > today - 30),
            'overall', (select jsonb_build_object('days', count(distinct s.target_day), 'size', coalesce(sum(s.size), 0),
                    'hits', coalesce(sum(s.hits), 0))
                from everycoll.keyword_forecast_scores s join everycoll.collection_countries c on c.code = s.country_code and c.enabled
                where s.target_day > today - 30));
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
    elsif action = 'stats' then
        perform everycoll.keyword_forecast_refresh();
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
                'countries', (select coalesce(jsonb_agg(jsonb_build_object('code', country_code, 'days', days, 'size', size,
                        'hits', hits, 'hits50', hits50) order by country_code), '[]'::jsonb) from (
                    select country_code, count(*) as days, sum(size) as size, sum(hits) as hits, sum(hits50) as hits50
                    from everycoll.keyword_forecast_scores where target_day > today - 30 group by country_code) by_country),
                'days', (select coalesce(jsonb_agg(jsonb_build_object('day', target_day, 'size', size, 'hits', hits,
                        'hits50', hits50) order by target_day), '[]'::jsonb) from (
                    select s.target_day, sum(s.size) as size, sum(s.hits) as hits, sum(s.hits50) as hits50
                    from everycoll.keyword_forecast_scores s
                    join everycoll.collection_countries c on c.code = s.country_code and c.enabled
                    where s.target_day > today - 30 group by s.target_day) by_day)));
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

revoke all on function everycoll.note_login(), everycoll.keyword_days(), everycoll.keyword_forecast_refresh(),
    everycoll.collection_request(text,jsonb), everycoll.collection_access(text,text,jsonb),
    everycoll.admin_access(text,text,jsonb) from public, anon, authenticated;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'everycoll_dashboard') then
        grant execute on function everycoll.collection_access(text,text,jsonb), everycoll.admin_access(text,text,jsonb)
            to everycoll_dashboard;
    end if;
    if exists (select 1 from pg_roles where rolname = 'everycoll_worker') then
        grant execute on function everycoll.collection_request(text,jsonb) to everycoll_worker;
    end if;
end $$;
commit;
