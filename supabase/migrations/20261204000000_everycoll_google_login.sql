begin;

-- Existing accounts keep their password and recovery credentials. Google-only
-- accounts use the stable subject issued by accounts.google.com for this service.
alter table everycoll.accounts
    add column google_subject text collate "C" unique
        check (google_subject ~ '^[!-~]{1,255}$'),
    alter column verifier drop not null,
    alter column recovery_hash drop not null,
    add constraint accounts_login_method check (
        (google_subject is null and verifier is not null and recovery_hash is not null)
        or (google_subject is not null and verifier is null and recovery_hash is null)
    );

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
        elsif action = 'recover' then
            update everycoll.accounts set verifier=p->>'verifier', recovery_hash=p->>'newRecoveryHash'
            where username=p->>'username' and recovery_hash=p->>'recoveryHash' returning * into owner;
            if not found then return '{"error":"invalid_recovery"}'::jsonb; end if;
            delete from everycoll.account_sessions where account_id=owner.id;
        else
            select * into owner from everycoll.accounts where username=p->>'username' and verifier=p->>'verifier' for share;
            if not found then return '{"error":"invalid_login"}'::jsonb; end if;
        end if;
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
    where s.token_hash=token and s.expires_at > now() for share of s;
    if not found then return '{"error":"signed_out"}'::jsonb; end if;
    if action = 'session' then
        return jsonb_build_object('id',owner.id,'username',owner.username,'briefingHandle',owner.briefing_handle);
    end if;
    if p->>'actor' is distinct from owner.id::text then return '{"error":"different_account"}'::jsonb; end if;
    if action = 'candidates' then
        select coalesce(jsonb_agg(jsonb_build_object('videoId',video_id,'savedAt',saved_at,'note',note,'used',used)
                   order by saved_at desc,video_id),'[]'::jsonb) into items
        from everycoll.account_candidates where account_id=owner.id;
        return jsonb_build_object('entries',items);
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
commit;
