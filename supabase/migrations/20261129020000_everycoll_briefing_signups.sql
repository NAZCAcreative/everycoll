begin;
create table if not exists everycoll.briefing_signups (
    email text primary key check (length(email) between 3 and 254 and email = lower(btrim(email))),
    manage_hash text not null unique check (manage_hash ~ '^[0-9a-f]{64}$'),
    country_code text not null check (country_code ~ '^[A-Z]{2}$'),
    topics text[] not null check (cardinality(topics) between 1 and 20),
    consent_version text not null,
    consented_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
alter table everycoll.briefing_signups enable row level security;
revoke all on everycoll.briefing_signups from public, anon, authenticated;
comment on table everycoll.briefing_signups is 'Email briefing opt-in requests with explicit consent and interests; the address is self-reported.';

create or replace function everycoll.briefing_signup(action text, handle_hash text, settings jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    address text := lower(btrim(settings->>'email'));
    market text := settings->>'country';
    choices text[];
    owned everycoll.briefing_signups%rowtype;
begin
    if handle_hash is null or handle_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid handle'; end if;
    if action = 'read' then
        select * into owned from everycoll.briefing_signups where manage_hash=handle_hash;
        if not found then return '{}'::jsonb; end if;
        return jsonb_build_object('country',owned.country_code,'topics',owned.topics,
            'maskedEmail',left(owned.email,1)||'…@'||split_part(owned.email,'@',2));
    elsif action = 'cancel' then
        delete from everycoll.briefing_signups where manage_hash=handle_hash;
    elsif action in ('create','update') then
        select array_agg(distinct choice order by choice) into choices from jsonb_array_elements_text(settings->'topics') as choice;
        if market is null or market not in ('KR','US','JP','IN','RU','ID','TH','PH','VN','LK')
          or coalesce(cardinality(choices),0) not between 1 and 20
          or not choices <@ array['gaming','music','travel','education','sports','entertainment','film','comedy','news','technology',
              'autos','animals','people','howto','food','fashion','beauty','fitness','business','hobby'] then
            raise exception 'Invalid interests';
        end if;
        if action='create' then
            if address is null or address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
              or (settings->'consent') is distinct from 'true'::jsonb then raise exception 'Invalid signup'; end if;
            insert into everycoll.briefing_signups(email,manage_hash,country_code,topics,consent_version)
            values (address,handle_hash,market,choices,'briefing-v1') on conflict do nothing;
        else
            update everycoll.briefing_signups set country_code=market,topics=choices,updated_at=now() where manage_hash=handle_hash;
            if not found then return jsonb_build_object('missing',true); end if;
        end if;
    else
        raise exception 'Invalid action';
    end if;
    return '{}'::jsonb;
end;
$$;
revoke all on function everycoll.briefing_signup(text,text,jsonb) from public, anon, authenticated;
commit;
