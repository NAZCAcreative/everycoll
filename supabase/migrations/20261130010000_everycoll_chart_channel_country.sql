begin;
-- Keep evidence for older chart candidates alongside their dated collection.
create table everycoll.kr_chart_registrations (
    run_id uuid not null references everycoll.kr_chart_work(run_id) on delete cascade,
    channel_id text not null check (channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
    country_code text check (country_code ~ '^[A-Z]{2}$'),
    checked_at timestamptz not null,
    primary key(run_id,channel_id)
);
alter table everycoll.kr_chart_registrations enable row level security;
create policy kr_chart_registration_access on everycoll.kr_chart_registrations for all using (
    exists (select 1 from everycoll.kr_chart_work w where w.run_id=kr_chart_registrations.run_id)
);
revoke all on everycoll.kr_chart_registrations from public, anon, authenticated;

create view everycoll.kr_registered_chart_videos with (security_invoker=true) as
select v.run_id,v.position,v.video_id,v.views,v.video || jsonb_strip_nulls(jsonb_build_object(
    'channelCountry','KR','channelCountryCheckedAt',coalesce(v.video->>'channelCountryCheckedAt',p.checked_at::text))) as video
from everycoll.kr_chart_videos v
left join everycoll.kr_chart_registrations p on p.run_id=v.run_id and p.channel_id=v.video->>'channelId'
where coalesce(v.video->>'channelCountry',v.video#>>'{chartOrigin,channelCountry}',p.country_code)='KR';
revoke all on everycoll.kr_registered_chart_videos from public, anon, authenticated;
do $$ begin
    if exists (select 1 from pg_roles where rolname='everycoll_worker') then
        grant select,insert on everycoll.kr_chart_registrations to everycoll_worker;
        grant select on everycoll.kr_registered_chart_videos to everycoll_worker;
    end if;
end $$;
commit;
