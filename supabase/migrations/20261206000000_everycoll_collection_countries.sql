begin;

-- Which countries the scheduled collection covers. An administrator pauses a
-- country on the administration page; the collector skips it from its next run
-- and the site leaves it out of every list.
create table if not exists everycoll.collection_countries (
    code text primary key check (code ~ '^[A-Z]{2}$'),
    enabled boolean not null default true,
    updated_at timestamptz not null default now()
);
alter table everycoll.collection_countries enable row level security;
insert into everycoll.collection_countries(code)
values ('KR'),('TH'),('VN'),('US'),('PH'),('JP'),('LK'),('RU'),('IN'),('ID')
on conflict do nothing;

-- Anyone served by the dashboard backend may read the list. Only an
-- administrator's live session changes it, and one country always stays on.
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
        return jsonb_build_object('changed', changed);
    end if;
    raise exception 'Unknown collection action';
end $$;
revoke all on function everycoll.collection_access(text,text,jsonb) from public, anon, authenticated;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'everycoll_dashboard') then
        grant execute on function everycoll.collection_access(text,text,jsonb) to everycoll_dashboard;
    end if;
    -- The collector only reads which countries are paused.
    if exists (select 1 from pg_roles where rolname = 'everycoll_worker') then
        grant select on everycoll.collection_countries to everycoll_worker;
        if not exists (select 1 from pg_policies where schemaname = 'everycoll'
            and tablename = 'collection_countries' and policyname = 'collector_read_countries') then
            create policy collector_read_countries on everycoll.collection_countries
                for select to everycoll_worker using (true);
        end if;
    end if;
end $$;
commit;
