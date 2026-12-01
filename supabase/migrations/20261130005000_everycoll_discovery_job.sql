begin;
-- Service-only job lease and checked observation writes.
create or replace function public.everycoll_discovery_task(action text, inputs jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    tick timestamptz := date_bin(interval '3 hours',now(),'2000-01-01 00:00Z'::timestamptz);
    today date := (now() at time zone 'Asia/Seoul')::date;
    lease uuid; n integer;
begin
    if action='start' then
        insert into everycoll.discovery_slots as j(slot,token,started_at) values(tick,gen_random_uuid(),now())
        on conflict(slot) do update set token=excluded.token,started_at=excluded.started_at
          where j.completed_at is null and j.started_at<now()-interval '8 minutes'
        returning token into lease;
        if lease is null then return jsonb_build_object('busy',true); end if;
        return jsonb_build_object('slot',tick,'token',lease);
    end if;
    select token into lease from everycoll.discovery_slots where slot=(inputs->>'slot')::timestamptz
      and token=(inputs->>'token')::uuid and completed_at is null and started_at>now()-interval '8 minutes' for update;
    if lease is null then raise exception 'Invalid discovery lease'; end if;
    if action='candidates' then
        return (with active as materialized (
                select * from everycoll.discovery_observations o where day=today and expires_at>now()
            ), latest as (
                select video_id,min(observed_at) as first_at,max(observed_at) as last_at,
                    bool_or(recheck) as checked from active group by video_id
                having max(observed_at)<=now()-interval '3 hours' or not bool_or(displayable)
            ), origins as (
                select distinct on(o.video_id) o.video_id,o.market,o.route,o.detail,o.published_at,l.first_at,l.last_at,l.checked
                from active o join latest l using(video_id)
                order by o.video_id,case o.route when 'trend_search' then 0 when 'exploration' then 1 when 'channel_upload' then 2 else 3 end,
                    o.observed_at desc,o.market,o.detail
            ), balanced as (
                select o.*,row_number() over(partition by market,checked order by
                    case when route='trend_search' or exists(select from everycoll.discovery_trend_matches m where m.day=today
                        and m.market=o.market and m.video_id=o.video_id and m.expires_at>now()) then 0 when route='exploration' then 1 else 2 end,
                    last_at,published_at desc,video_id) as turn
                from origins o
            ), chosen as (select * from balanced order by turn,checked desc,market limit 600),
            channels as (
                select distinct on(o.market,o.channel_id) o.market,o.channel_id,o.route,o.observed_at from active o
                where o.market in (select jsonb_array_elements_text(inputs->'markets'))
                order by o.market,o.channel_id,case when o.route in ('channel_upload','topic_search','exploration') then 0 else 1 end,o.observed_at desc
            ), seeds as (select *,row_number() over(partition by market order by
                case when route in ('channel_upload','topic_search','exploration') then 0 else 1 end,
                md5(channel_id||tick::text)) as turn from channels)
            select jsonb_build_object('videos',coalesce((select jsonb_agg(jsonb_build_object('id',video_id,'market',market,
                'route',route,'detail',detail) order by turn,market) from chosen),'[]'::jsonb),
                'channels',coalesce((select jsonb_agg(jsonb_build_object('id',channel_id,'market',market) order by turn,market)
                from seeds where turn<=6),'[]'::jsonb)));
    elsif action='save' then
        if jsonb_typeof(inputs->'rows') is distinct from 'array' or jsonb_array_length(inputs->'rows')>400 then raise exception 'Invalid batch'; end if;
        insert into everycoll.discovery_observations(observed_at,video_id,channel_id,title,published_at,views,market,route,detail,recheck,displayable,expires_at)
        select x.at,x.id,x.channel,left(x.title,500),x.published,x.views::numeric,x.market,x.route,left(x.detail,160),x.recheck,true,x.at+interval '7 days'
        from jsonb_to_recordset(inputs->'rows') as x(at timestamptz,id text,channel text,title text,published timestamptz,
            views text,market text,route text,detail text,recheck boolean)
        where x.at between now()-interval '8 minutes' and clock_timestamp()+interval '5 seconds'
          and x.published<=x.at and x.title<>'' and x.detail<>'' and x.views ~ '^[0-9]{1,20}$'
          and ((x.recheck and exists(select from everycoll.discovery_observations o where o.video_id=x.id and o.market=x.market
                and o.route=x.route and o.detail=x.detail and o.channel_id=x.channel and o.expires_at>now() and o.observed_at<x.at))
            or (not x.recheck and x.route in ('trend_search','exploration','channel_upload')))
        on conflict do nothing;
        get diagnostics n = row_count;
        return to_jsonb(n);
    elsif action='finish' then
        update everycoll.discovery_slots set completed_at=now(),result=inputs->'result' where token=lease;
        return 'true'::jsonb;
    end if;
    raise exception 'Unknown discovery action';
end $$;
revoke all on function public.everycoll_discovery_task(text,jsonb) from public,anon,authenticated;
do $$ begin if exists(select from pg_roles where rolname='everycoll_worker') then
    grant execute on function public.everycoll_discovery_task(text,jsonb) to everycoll_worker;
end if; end $$;
notify pgrst,'reload schema';
commit;
