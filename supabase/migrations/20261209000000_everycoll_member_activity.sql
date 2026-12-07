-- What members open: a count per member, menu and day, the time of the last click,
-- and the Google address a member signed in with, shown only to administrators.
begin;

create table if not exists everycoll.account_emails (
    account_id uuid primary key references everycoll.accounts(id) on delete cascade,
    email text not null check (length(email) between 3 and 320),
    updated_at timestamptz not null default now()
);

create table if not exists everycoll.menu_clicks (
    account_id uuid not null references everycoll.accounts(id) on delete cascade,
    menu text not null check (menu ~ '^[a-z][a-z0-9-]{0,39}$'),
    day date not null,
    clicks integer not null default 0 check (clicks >= 0),
    last_at timestamptz not null default now(),
    primary key (account_id, menu, day)
);
create index if not exists menu_clicks_day on everycoll.menu_clicks(day);

alter table everycoll.account_emails enable row level security;
alter table everycoll.menu_clicks enable row level security;
revoke all on everycoll.account_emails, everycoll.menu_clicks from public, anon, authenticated;

create or replace function everycoll.activity_access(action text, token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    actor everycoll.accounts%rowtype;
    today date := (now() at time zone 'Asia/Seoul')::date;
    wanted uuid[];
begin
    select a.* into actor from everycoll.account_sessions s join everycoll.accounts a on a.id = s.account_id
    where s.token_hash = token and s.expires_at > now() and not a.blocked;
    if not found then return '{"error":"signed_out"}'::jsonb; end if;

    -- A member's own click on a menu, or the opening of a page.
    if action = 'click' then
        if p->>'menu' is null or p->>'menu' !~ '^[a-z][a-z0-9-]{0,39}$' then return '{"error":"invalid_request"}'::jsonb; end if;
        insert into everycoll.menu_clicks as c (account_id, menu, day, clicks, last_at)
        values (actor.id, p->>'menu', today, 1, now())
        on conflict (account_id, menu, day) do update set clicks = c.clicks + 1, last_at = now();
        -- Counts are kept for ninety days.
        if random() < 0.02 then delete from everycoll.menu_clicks where day < today - 90; end if;
        return '{"ok":true}'::jsonb;
    end if;
    -- The verified address of the Google account that has just signed in.
    if action = 'email' then
        if p->>'email' is null or length(p->>'email') not between 3 and 320 then return '{"error":"invalid_request"}'::jsonb; end if;
        insert into everycoll.account_emails as e (account_id, email) values (actor.id, p->>'email')
        on conflict (account_id) do update set email = excluded.email, updated_at = now()
            where e.email is distinct from excluded.email;
        return '{"ok":true}'::jsonb;
    end if;

    if not actor.is_admin then return '{"error":"forbidden"}'::jsonb; end if;
    if p->>'actor' is distinct from actor.id::text then return '{"error":"different_account"}'::jsonb; end if;

    -- For the listed members: the address, the last click and the menus used in thirty days.
    if action = 'members' then
        select coalesce(array_agg(value::uuid), '{}') into wanted
        from jsonb_array_elements_text(coalesce(p->'ids', '[]'::jsonb)) v(value)
        where value ~ '^[0-9a-f-]{36}$';
        return jsonb_build_object('members', (select coalesce(jsonb_object_agg(a.id, jsonb_build_object(
                'email', (select e.email from everycoll.account_emails e where e.account_id = a.id),
                'lastClickAt', (select max(c.last_at) from everycoll.menu_clicks c where c.account_id = a.id),
                'clicks', (select coalesce(sum(c.clicks), 0) from everycoll.menu_clicks c
                    where c.account_id = a.id and c.day > today - 30),
                'menus', (select coalesce(jsonb_agg(jsonb_build_object('menu', menu, 'clicks', total) order by total desc, menu), '[]'::jsonb)
                    from (select c.menu, sum(c.clicks) as total from everycoll.menu_clicks c
                        where c.account_id = a.id and c.day > today - 30 group by c.menu) used))), '{}'::jsonb)
            from everycoll.accounts a where a.id = any(wanted)));
    end if;
    -- Every menu's use in thirty days, and the clicks of each day.
    if action = 'report' then
        return jsonb_build_object(
            'menus', (select coalesce(jsonb_agg(jsonb_build_object('menu', menu, 'clicks', total, 'members', people)
                    order by total desc, menu), '[]'::jsonb)
                from (select c.menu, sum(c.clicks) as total, count(distinct c.account_id) as people
                    from everycoll.menu_clicks c where c.day > today - 30 group by c.menu) used),
            'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d.day::date,
                    'clicks', (select coalesce(sum(c.clicks), 0) from everycoll.menu_clicks c where c.day = d.day::date),
                    'members', (select count(distinct c.account_id) from everycoll.menu_clicks c where c.day = d.day::date))
                    order by d.day), '[]'::jsonb)
                from generate_series(today - 29, today, interval '1 day') d(day)));
    end if;
    raise exception 'Unknown activity action';
end $$;

revoke all on function everycoll.activity_access(text,text,jsonb) from public, anon, authenticated;
do $$ begin
    if exists (select 1 from pg_roles where rolname = 'everycoll_dashboard') then
        grant execute on function everycoll.activity_access(text,text,jsonb) to everycoll_dashboard;
    end if;
end $$;
commit;
