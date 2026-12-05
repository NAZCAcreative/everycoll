begin;

-- The dashboard backend decides who administers from its configured,
-- Google-verified addresses and passes only the outcome. No address is stored.
alter table everycoll.accounts
    add column if not exists is_admin boolean not null default false,
    add column if not exists blocked boolean not null default false,
    -- The member's chosen countries, topics and watched terms for their own page.
    add column if not exists interests jsonb
        check (jsonb_typeof(interests) = 'object' and octet_length(interests::text) <= 4096);

-- Replacing the existing entry point preserves the dashboard role's execute grant.
create or replace function everycoll.account_access(action text, token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    owner everycoll.accounts%rowtype;
    changed integer;
    items jsonb;
begin
    if action = 'lookup' then
        select * into owner from everycoll.accounts where username = p->>'username';
        return jsonb_build_object('verifier', owner.verifier);
    end if;
    if action in ('register','login','recover','google_login') then
        if action = 'register' then
            insert into everycoll.accounts(username,verifier,recovery_hash,briefing_handle)
            values(p->>'username',p->>'verifier',p->>'newRecoveryHash',p->>'briefingHandle')
            on conflict(username) do nothing returning * into owner;
            if not found then return '{"error":"username_taken"}'::jsonb; end if;
        elsif action = 'google_login' then
            -- The backend supplies a verified Google subject. Concurrent first logins
            -- share one account, including its original private briefing handle.
            insert into everycoll.accounts(username, google_subject, briefing_handle)
            values('구글_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20),
                   p->>'subject', p->>'briefingHandle')
            on conflict (google_subject) do update set google_subject = excluded.google_subject
            returning * into owner;
            -- Each sign-in follows the backend's current administrator list.
            if p ? 'admin' and owner.is_admin is distinct from (p->>'admin')::boolean then
                update everycoll.accounts set is_admin = (p->>'admin')::boolean where id = owner.id
                returning * into owner;
            end if;
        elsif action = 'recover' then
            update everycoll.accounts set verifier=p->>'verifier', recovery_hash=p->>'newRecoveryHash'
            where username=p->>'username' and recovery_hash=p->>'recoveryHash' returning * into owner;
            if not found then return '{"error":"invalid_recovery"}'::jsonb; end if;
            delete from everycoll.account_sessions where account_id=owner.id;
        else
            select * into owner from everycoll.accounts where username=p->>'username' and verifier=p->>'verifier' for share;
            if not found then return '{"error":"invalid_login"}'::jsonb; end if;
        end if;
        if owner.blocked and not owner.is_admin then return '{"error":"blocked"}'::jsonb; end if;
        delete from everycoll.account_sessions where token_hash=p->>'previousToken' or expires_at <= now();
        insert into everycoll.account_sessions(token_hash,account_id,expires_at) values(token,owner.id,now()+interval '30 days');
        return jsonb_build_object('id',owner.id,'username',owner.username);
    end if;
    if action = 'logout' then
        if p->>'actor' is not null and exists(select 1 from everycoll.account_sessions
            where token_hash=token and expires_at > now() and account_id::text <> p->>'actor') then
            return '{"error":"different_account"}'::jsonb;
        end if;
        delete from everycoll.account_sessions where token_hash=token;
        return '{}'::jsonb;
    end if;
    select a.* into owner from everycoll.account_sessions s join everycoll.accounts a on a.id=s.account_id
    where s.token_hash=token and s.expires_at > now() and (a.is_admin or not a.blocked) for share of s;
    if not found then return '{"error":"signed_out"}'::jsonb; end if;
    if action = 'session' then
        return jsonb_build_object('id',owner.id,'username',owner.username,'briefingHandle',owner.briefing_handle,
            'isAdmin',owner.is_admin);
    end if;
    if p->>'actor' is distinct from owner.id::text then return '{"error":"different_account"}'::jsonb; end if;
    if action = 'candidates' then
        select coalesce(jsonb_agg(jsonb_build_object('videoId',video_id,'savedAt',saved_at,'note',note,'used',used)
                   order by saved_at desc,video_id),'[]'::jsonb) into items
        from everycoll.account_candidates where account_id=owner.id;
        return jsonb_build_object('entries',items);
    elsif action = 'interests' then
        return jsonb_build_object('interests',owner.interests);
    elsif action = 'save_interests' then
        update everycoll.accounts set interests = p->'interests' where id = owner.id;
    elsif action = 'add' then
        insert into everycoll.account_candidates(account_id,video_id,saved_at)
        values(owner.id,p->>'videoId',floor(extract(epoch from now())*1000)::bigint) on conflict do nothing;
    elsif action = 'import' then
        insert into everycoll.account_candidates(account_id,video_id,saved_at,note,used)
        select owner.id, v->>'videoId', (v->>'savedAt')::bigint, v->>'note', (v->>'used')::boolean
        from jsonb_array_elements(p->'entries') v on conflict do nothing;
    elsif action = 'edit' then
        update everycoll.account_candidates set
            note=coalesce(p->>'note',note), used=coalesce((p->>'used')::boolean,used)
        where account_id=owner.id and video_id=p->>'videoId';
    elsif action = 'remove' then
        delete from everycoll.account_candidates where account_id=owner.id and video_id=p->>'videoId';
    else
        raise exception 'Unknown account action';
    end if;
    get diagnostics changed = row_count;
    return jsonb_build_object('changed',changed);
end $$;
revoke all on function everycoll.account_access(text,text,jsonb) from public, anon, authenticated;

-- Only an administrator's live session can read member activity or change
-- another member's access. Sessions last 30 days, so the newest expiry dates
-- the latest sign-in.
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
                order by scheduled_for desc limit 20) failed));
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
        return jsonb_build_object('changed', changed);
    end if;
    raise exception 'Unknown admin action';
end $$;
revoke all on function everycoll.admin_access(text,text,jsonb) from public, anon, authenticated;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'everycoll_dashboard') then
        -- The account entry point is granted here too, for a role created before accounts existed.
        grant execute on function everycoll.account_access(text,text,jsonb), everycoll.admin_access(text,text,jsonb)
            to everycoll_dashboard;
    end if;
end $$;
commit;
