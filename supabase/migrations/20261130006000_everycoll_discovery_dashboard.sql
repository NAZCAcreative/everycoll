begin;
create or replace function everycoll.discovery_dashboard(d date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare today date := (now() at time zone 'Asia/Seoul')::date; saved jsonb; current_report jsonb; last_pass jsonb;
begin
    d := coalesce(d,today);
    if d>today then return null; end if;
    select report into saved from everycoll.discovery_daily_totals where day=d;
    if d=today or exists(select from everycoll.discovery_observations where day=d and expires_at>now()) then
        current_report := everycoll.discovery_report(d);
        if saved is not null and d<today-1 then current_report := current_report||saved; end if;
        select jsonb_build_object('at',completed_at,'status',result->'status','saved',result->'saved','sourceErrors',result->'sourceErrors')
          into last_pass from everycoll.discovery_slots where (completed_at at time zone 'Asia/Seoul')::date=d order by completed_at desc limit 1;
        return current_report||jsonb_build_object('lastPass',last_pass);
    end if;
    return saved||jsonb_build_object('rising','[]'::jsonb,'events','[]'::jsonb);
end $$;
revoke all on function everycoll.discovery_dashboard(date) from public,anon,authenticated;
commit;
