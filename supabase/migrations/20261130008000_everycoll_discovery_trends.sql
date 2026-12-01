begin;
create table everycoll.discovery_rss_requests (
    slot timestamptz not null,market text not null,request_id bigint unique not null,processed_at timestamptz,status integer,
    primary key(slot,market)
);
alter table everycoll.discovery_rss_requests enable row level security;

-- Match published feed terms to actual prior video observations. This adds
-- discovery evidence, never another view measurement or a new video ID.
create function everycoll.match_discovery_trends(country text,read_at timestamptz,terms text[])
returns integer language plpgsql security definer set search_path='' as $$
declare d date := (read_at at time zone 'Asia/Seoul')::date; n integer;
begin
    if read_at>now() or read_at<now()-interval '1 day' then return 0; end if;
    with latest as materialized (
        select distinct on(o.video_id) o.video_id,o.observed_at,o.channel_id,o.title,o.expires_at
        from everycoll.discovery_observations o where o.day=d and o.market=country and o.expires_at>now() and o.observed_at<=read_at
        order by o.video_id,o.observed_at desc
    ), terms_clean as (
        select distinct trim(q) as term,trim(regexp_replace(lower(q),'[^[:alnum:]]+',' ','g')) as phrase
        from unnest(terms[1:5]) q where length(trim(q)) between 2 and 120
    ), titles as materialized (
        select l.*,trim(regexp_replace(lower(l.title),'[^[:alnum:]]+',' ','g')) as words from latest l
    ), hits as (
        select distinct on(t.term,o.channel_id) t.term,o.* from terms_clean t join titles o on length(t.phrase)>=2 and
            case when t.phrase ~ '^[a-z0-9 ]+$' then strpos(' '||o.words||' ',' '||t.phrase||' ')>0
                 else strpos(replace(o.words,' ',''),replace(t.phrase,' ',''))>0 end
        order by t.term,o.channel_id,o.observed_at desc,o.video_id
    ), numbered as (select *,row_number() over(partition by term order by observed_at desc,video_id) as r from hits)
    insert into everycoll.discovery_trend_matches(day,market,term,video_id,trend_at,video_at,expires_at)
    select d,country,term,video_id,read_at,observed_at,least(expires_at,read_at+interval '7 days') from numbered where r<=30
    on conflict(day,market,term,video_id) do nothing;
    get diagnostics n=row_count;
    return n;
end $$;
revoke all on function everycoll.match_discovery_trends(text,timestamptz,text[]) from public,anon,authenticated;
commit;
