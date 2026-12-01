begin;

create table if not exists everycoll.accounts (
    id uuid primary key default gen_random_uuid(),
    username text collate "C" not null unique check (username ~ '^[a-z0-9가-힣_]{3,30}$'),
    verifier text not null check (verifier ~ '^s1[$][0-9a-f]{32}[$][0-9a-f]{64}$'),
    recovery_hash text not null check (recovery_hash ~ '^[0-9a-f]{64}$'),
    briefing_handle text not null unique check (briefing_handle ~ '^[0-9a-f]{64}$'),
    created_at timestamptz not null default now()
);
create table if not exists everycoll.account_sessions (
    token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
    account_id uuid not null references everycoll.accounts on delete cascade,
    expires_at timestamptz not null
);
create index if not exists account_sessions_owner on everycoll.account_sessions(account_id);
create index if not exists account_sessions_expiry on everycoll.account_sessions(expires_at);
create table if not exists everycoll.account_candidates (
    account_id uuid not null references everycoll.accounts on delete cascade,
    video_id text not null check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
    saved_at bigint not null check (saved_at >= 0),
    note text not null default '' check (length(note) <= 8192),
    used boolean not null default false,
    primary key(account_id, video_id)
);
alter table everycoll.accounts enable row level security;
alter table everycoll.account_sessions enable row level security;
alter table everycoll.account_candidates enable row level security;
revoke all on everycoll.accounts, everycoll.account_sessions, everycoll.account_candidates from public, anon, authenticated;

-- Only the dashboard backend calls this function. No browser role can read verifiers or session hashes.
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
    if action in ('register','login','recover') then
        if action = 'register' then
            insert into everycoll.accounts(username,verifier,recovery_hash,briefing_handle)
            values(p->>'username',p->>'verifier',p->>'newRecoveryHash',p->>'briefingHandle')
            on conflict(username) do nothing returning * into owner;
            if not found then return '{"error":"username_taken"}'::jsonb; end if;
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
