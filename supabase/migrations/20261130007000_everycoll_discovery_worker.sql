begin;
revoke all on function public.everycoll_discovery_task(text,jsonb) from public,anon,authenticated;
do $$ begin
    if exists(select from pg_roles where rolname='everycoll_worker') then
        grant execute on function public.everycoll_discovery_task(text,jsonb) to everycoll_worker;
    end if;
    if exists(select from pg_roles where rolname='service_role') then
        revoke execute on function public.everycoll_discovery_task(text,jsonb) from service_role;
    end if;
end $$;
commit;
