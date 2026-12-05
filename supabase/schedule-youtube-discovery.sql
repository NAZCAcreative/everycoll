begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
-- The collector runs at 09:00 KST. Import newly completed original runs
-- independently of the intraday worker or the availability of external feeds.
select cron.schedule('everycoll-discovery-import','*/10 * * * *',
    $$select everycoll.discovery_maintenance()$$);
create or replace function everycoll.request_discovery_rss() returns void language plpgsql security definer set search_path='' as $$
declare tick timestamptz := date_bin(interval '3 hours',now(),'2000-01-01 00:00Z'::timestamptz); country text;
begin
    if not pg_try_advisory_xact_lock(hashtextextended('everycoll:rss',0)) then return; end if;
    -- Countries paused on the administration page are not requested.
    foreach country in array array(select m from unnest(array['KR','JP','TH','VN','US','PH','LK','RU','IN','ID']) m
        where not exists(select from everycoll.collection_countries c where c.code=m and not c.enabled)) loop
        if not exists(select from everycoll.discovery_rss_requests where slot=tick and market=country) then
            insert into everycoll.discovery_rss_requests(slot,market,request_id)
            values(tick,country,net.http_get(url:='https://trends.google.com/trending/rss',params:=jsonb_build_object('geo',country),timeout_milliseconds:=15000));
        end if;
    end loop;
end $$;
create or replace function everycoll.read_discovery_rss() returns void language plpgsql security definer set search_path='' as $$
declare row record; terms text[];
begin
    for row in select q.request_id,q.market,n.status_code,n.created,n.content from everycoll.discovery_rss_requests q
        join net._http_response n on n.id=q.request_id where q.processed_at is null order by q.slot,q.market for update of q skip locked
    loop
        if row.status_code=200 and length(row.content)<500000 and row.content !~* '<!DOCTYPE' and xml_is_well_formed_document(row.content) then
            select array_agg(term order by pos) into terms from xmltable('/rss/channel/item' passing xmlparse(document row.content)
               columns pos for ordinality,term text path 'title') x where pos<=5;
            perform everycoll.match_discovery_trends(row.market,row.created,terms);
        end if;
        update everycoll.discovery_rss_requests set processed_at=now(),status=row.status_code where request_id=row.request_id;
    end loop;
    delete from everycoll.discovery_trend_matches where expires_at<=now();
    delete from everycoll.discovery_rss_requests where slot<now()-interval '7 days';
end $$;
revoke all on function everycoll.request_discovery_rss(),everycoll.read_discovery_rss() from public,anon,authenticated;
select cron.schedule('everycoll-discovery-rss','12 0,3,6,9,12,21 * * *',$$select everycoll.request_discovery_rss()$$);
select cron.schedule('everycoll-discovery-rss-results','14,17,39 0,3,6,9,12,21 * * *',$$select everycoll.read_discovery_rss()$$);
commit;
