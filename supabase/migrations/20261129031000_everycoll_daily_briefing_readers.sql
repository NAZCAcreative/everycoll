begin;
create or replace view everycoll.briefing_cards with (security_invoker=true) as
select r.country_code,r.scope_key,r.scheduled_for,(r.observed_at at time zone 'Asia/Seoul')::date as issue_day,
  r.observed_at,r.expires_at,r.dashboard_allowed,e.preview || jsonb_build_object(
    'code',r.country_code,'topic',r.scope_key,'archiveDate',(r.observed_at at time zone 'Asia/Seoul')::date,
    'observedAt',r.observed_at,'validUntil',r.expires_at,'status','succeeded',
    'videoCount',e.video_count,'keywordCount',e.keyword_count) as card
from everycoll.briefing_editions e join everycoll.collection_runs r on r.id=e.run_id
where r.status='succeeded' and r.expires_at>now() and r.dataset='live' and r.access_scope='public'
  and r.platform='youtube' and r.source='category_top';
revoke all on everycoll.briefing_cards from public,anon,authenticated;

create or replace function everycoll.briefing_preview(market text,topic text,day date) returns jsonb
language sql stable security definer set search_path='' as $$
    with days as (
        select distinct c.issue_day,c.scheduled_for from everycoll.briefing_cards c where c.country_code=market
    ), selected as (
        select * from days where day is null or issue_day=day order by issue_day desc,scheduled_for desc limit 1
    )
    select coalesce((select c.card from everycoll.briefing_cards c join selected using(issue_day,scheduled_for)
                     where c.country_code=market and c.scope_key=topic),
        jsonb_build_object('code',market,'topic',topic,'archiveDate',(select issue_day from selected),'status',coalesce(
          (select r.status from everycoll.collection_runs r join selected s on r.scheduled_for=s.scheduled_for
           where r.dataset='live' and r.platform='youtube' and r.source='category_top' and r.access_scope='public'
             and r.country_code=market and r.scope_key=topic and r.expires_at>now() and r.status<>'succeeded'),'missing'),
          'keywords','[]'::jsonb,'videos','[]'::jsonb)) || jsonb_build_object('availableDates',
        array(select distinct issue_day from days order by issue_day desc))
$$;

create or replace function everycoll.subscriber_issues(handle text,day date) returns jsonb
language sql stable security definer set search_path='' as $$
    with eligible as (select * from everycoll.briefing_outbox where subscriber=handle and expires_at>now()),
    chosen as (select * from eligible where day is null or issue_day=day order by issue_day desc limit 1)
    select jsonb_build_object('availableDates',array(select issue_day from eligible order by issue_day desc),
      'issue',(select jsonb_build_object('archiveDate',o.issue_day,'country',o.country_code,'scheduledFor',o.scheduled_for,
        'topics',coalesce((select jsonb_agg(c.card order by ord) from unnest(o.topics) with ordinality t(id,ord)
           join everycoll.briefing_cards c on c.scope_key=t.id where c.country_code=o.country_code
             and c.issue_day=o.issue_day and c.scheduled_for=o.scheduled_for),'[]'::jsonb),
        'searches',coalesce((select jsonb_agg((k.report-'evidence') || jsonb_build_object('term',t.term,'evidence',
              jsonb_path_query_array(k.report,'$.evidence[0 to 2]')) order by t.ord)
            from unnest(o.terms) with ordinality t(term,ord) join everycoll.collection_runs r
              on r.scope_key=encode(sha256(convert_to(lower(t.term),'UTF8')),'hex')
            join everycoll.tracked_keyword_scores k on k.run_id=r.id
            where r.dataset='live' and r.platform='youtube' and r.access_scope='owner' and r.source='tracked_keyword_score'
              and r.status='succeeded' and r.expires_at>now() and r.country_code=o.country_code
              and r.scheduled_for=o.scheduled_for and (r.observed_at at time zone 'Asia/Seoul')::date=o.issue_day),'[]'::jsonb))
          from chosen o))
$$;

-- Keep old dashboard clients compatible. Only the holder of an existing handle
-- can change its watch list, and retrying a signup never replaces that list.
create or replace function everycoll.automatic_briefing(action text,handle_hash text,settings jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb; prior boolean; watched text[];
begin
    if handle_hash is null or handle_hash !~ '^[0-9a-f]{64}$' then raise exception 'Invalid handle'; end if;
    if action='issues' then return everycoll.subscriber_issues(handle_hash,(settings->>'date')::date); end if;
    if action='update' then perform 1 from everycoll.briefing_signups where manage_hash=handle_hash for update; end if;
    if action in ('create','update') and settings ? 'trackedTerms' then
        if jsonb_typeof(settings->'trackedTerms')<>'array' then raise exception 'Invalid watch list'; end if;
        if exists(select 1 from jsonb_array_elements_text(settings->'trackedTerms') t where t is null or
            length(btrim(t)) not between 1 and 80 or t ~ '[[:cntrl:]]') then raise exception 'Invalid watch term'; end if;
        select coalesce(array_agg(term order by first_position),'{}'::text[]) into watched from (
            select (array_agg(btrim(t) order by n))[1] as term,min(n) as first_position
            from jsonb_array_elements_text(settings->'trackedTerms') with ordinality q(t,n) group by lower(btrim(t))
        ) terms;
    end if;
    if action='create' then
        perform pg_advisory_xact_lock(hashtextextended(handle_hash,0));
        select exists(select 1 from everycoll.briefing_signups where manage_hash=handle_hash) into prior;
    end if;
    if action='update' and exists(select 1 from everycoll.briefing_signups s where s.manage_hash=handle_hash
        and s.country_code=settings->>'country' and s.topics=array(select distinct t from jsonb_array_elements_text(settings->'topics') t order by t)) then
        result := '{}'::jsonb;
    else
        result := everycoll.briefing_signup(action,handle_hash,settings);
    end if;
    if action='read' and result ? 'country' then
        return result || jsonb_build_object('trackedTerms',(select tracked_terms from everycoll.briefing_signups where manage_hash=handle_hash));
    end if;
    if watched is not null and (action='update' or (action='create' and not prior)) then
        update everycoll.briefing_signups set tracked_terms=watched,updated_at=now()
        where manage_hash=handle_hash and tracked_terms is distinct from watched;
    end if;
    return result;
end;
$$;
revoke all on function everycoll.briefing_preview(text,text,date),everycoll.subscriber_issues(text,date),
  everycoll.automatic_briefing(text,text,jsonb) from public,anon,authenticated;
commit;
