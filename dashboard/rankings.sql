with countries (display_order, code, name) as (
    values
        (1, 'KR', '한국'), (2, 'TH', '태국'), (3, 'VN', '베트남'),
        (4, 'US', '미국'), (5, 'PH', '필리핀'), (6, 'JP', '일본'),
        (7, 'LK', '스리랑카'), (8, 'RU', '러시아'), (9, 'IN', '인도'),
        (10, 'ID', '인도네시아')
), eligible_runs as (
    select r.*, (r.observed_at at time zone 'Asia/Seoul')::date as archive_day,
        case when r.scope_key = 'chart' then (r.parameters->>'maxResults')::int
             else substring(r.scope_key from '[0-9]+$')::int end as video_target
    from everycoll.collection_runs r
    join countries c on c.code = r.country_code
    where r.dataset = 'live' and r.platform = 'youtube'
      and r.source = 'most_popular' and (r.scope_key in ('chart:categories1000', 'chart')
           or r.scope_key ~ '^chart:top([1-9][0-9]{0,2}|1000)$')
      and r.access_scope = 'public' and r.expires_at > now() and (r.dashboard_allowed or not $5::boolean)
), batch as (
    select scheduled_for, scope_key, archive_day from eligible_runs
    where status = 'succeeded' and ($1::date is null or archive_day = $1::date)
      and ($3::timestamptz is null or scheduled_for=$3::timestamptz)
      and ($4::text is null or scope_key=$4::text)
    group by scheduled_for, scope_key, archive_day
    order by archive_day desc, scheduled_for desc,
        (scope_key = 'chart:categories1000') desc, max(video_target) desc nulls last, scope_key
    limit 1
), runs as (
    select r.* from eligible_runs r join batch b using (scheduled_for, scope_key)
    where r.status <> 'succeeded' or r.archive_day = b.archive_day
), selected_runs as materialized (
    select * from runs where $2::text is null or country_code=$2::text
), selected_videos as materialized (
    select v.run_id,v.item_key,v.position,v.external_id,v.title,v.permalink,v.source_published_at,
        v.author_external_id,v.source_category,v.attributes
    from selected_runs r join everycoll.items v on v.run_id=r.id
    where r.status='succeeded' and v.kind='video' and v.position between 1 and 1000
), channel_titles as materialized (
    select c.run_id, c.item_key, c.title
    from selected_runs r join everycoll.items c on c.run_id=r.id
    where r.status='succeeded' and c.item_key like 'profile:%'
), missing_profiles as materialized (
    select distinct run_id,author_external_id as channel_id from selected_videos
    where author_external_id is not null and
        (attributes->>'channelCountry' is null or attributes->>'channelCountryCheckedAt' is null)
), profiles as materialized (
    select distinct on (b.id,c.item->>'id') b.id as base_id,c.item->>'id' as channel_id,
        c.item#>>'{snippet,country}' as country,p.fetched_at
    from selected_runs b join everycoll.collection_runs t on t.scheduled_for=b.scheduled_for and t.country_code=b.country_code
    join everycoll.api_responses p on p.run_id=t.id
    cross join lateral jsonb_array_elements(p.payload->'items') c(item)
    where t.dataset='live' and t.platform='youtube' and t.source='category_top' and t.access_scope='public'
      and t.status='succeeded' and t.expires_at>now() and (t.dashboard_allowed or not $5::boolean)
      and exists (select 1 from missing_profiles)
      and (b.id,c.item->>'id') in (select run_id,channel_id from missing_profiles)
      and p.endpoint='/youtube/v3/channels' and p.http_status=200
      and p.response_key ~ '^local:(channels|(regional|popular|reference|discovered)-channels|travel-channels:[0-9a-f]{24})$'
      and (p.fetched_at at time zone 'Asia/Seoul')::date=b.archive_day
    order by b.id,c.item->>'id',p.fetched_at desc
), video_metrics as materialized (
    select r.id as run_id, totals.* from selected_runs r
    cross join lateral (
      select m.item_key,
        max(m.value) filter (where m.metric_name='statistics.viewCount') as views,
        max(m.value) filter (where m.metric_name='statistics.likeCount') as likes,
        max(m.value) filter (where m.metric_name='statistics.commentCount') as comments
      from everycoll.metrics m
      where m.run_id=r.id and m.metric_scope='object_total' and m.period='lifetime'
        and m.metric_name in ('statistics.viewCount','statistics.likeCount','statistics.commentCount')
      group by m.item_key
    ) totals where r.status='succeeded'
), videos as (
    select r.id as run_id, v.position,
        json_build_object(
            'rank', v.position, 'title', v.title, 'videoId', v.external_id,
            'observedAt',v.attributes->>'statisticsObservedAt',
            'url', v.permalink, 'publishedAt', v.source_published_at,
            'duration', v.attributes#>>'{contentDetails,duration}',
            'embedWidth', v.attributes#>>'{player,embedWidth}', 'embedHeight', v.attributes#>>'{player,embedHeight}',
            'channel', channel.title, 'channelId', v.author_external_id, 'categoryId', v.source_category,
            'channelCountry',coalesce(v.attributes->>'channelCountry',p.country),
            'channelCountryCheckedAt',coalesce(v.attributes->>'channelCountryCheckedAt',p.fetched_at::text),
            'chartOrigin', v.attributes->'chartOrigin','category',v.attributes->'editorialCategory','topicDetails',v.attributes->'topicDetails',
            'marketPlayable',coalesce(v.attributes#>>'{status,privacyStatus}'='public',false)
                and (v.attributes#>'{contentDetails,regionRestriction,allowed}' is null or
                    (v.attributes#>'{contentDetails,regionRestriction,allowed}') ? r.country_code)
                and not coalesce((v.attributes#>'{contentDetails,regionRestriction,blocked}') ? r.country_code,false),
            'tags', case when jsonb_typeof(v.attributes->'tags') = 'array'
                then v.attributes->'tags' else '[]'::jsonb end,
            'thumbnail', coalesce(
                v.attributes #>> '{thumbnails,maxres,url}',
                v.attributes #>> '{thumbnails,standard,url}',
                v.attributes #>> '{thumbnails,high,url}',
                v.attributes #>> '{thumbnails,medium,url}',
                v.attributes #>> '{thumbnails,default,url}'),
            'views', metrics.views, 'likes', metrics.likes, 'comments', metrics.comments
        ) as video
    from selected_runs r
    join selected_videos v on v.run_id = r.id
    left join profiles p on p.base_id=r.id and p.channel_id=v.author_external_id
    left join channel_titles channel on channel.run_id=v.run_id and channel.item_key='profile:' || v.author_external_id
    left join video_metrics metrics on metrics.run_id=v.run_id and metrics.item_key=v.item_key
), lists as materialized (
    select run_id, json_agg(video order by position) as videos from videos group by run_id
), expanded_charts as materialized (
    select w.run_id,json_build_object('runId',w.run_id,'target',10000,'outcome',w.outcome,'apiCalls',w.api_calls,
        'updatedAt',w.updated_at,'observedAt',max((e.video->>'observedAt')::timestamptz),
        'positions',json_agg(e.position order by e.views desc,e.position),'count',count(*)) as edition
    from selected_runs r join everycoll.kr_chart_work w on w.run_id=r.id
    cross join lateral (select v.position,v.views,v.video from everycoll.kr_registered_chart_videos v
      where v.run_id=w.run_id order by v.views desc,v.position limit 10000) e
    where not $6::boolean and r.country_code in ('KR','US') and r.status='succeeded'
    group by w.run_id,w.outcome,w.api_calls,w.updated_at
), keyword_lists as materialized (
    select k.run_id, json_agg(json_build_object(
        'rank', k.keyword_rank, 'term', k.term, 'videoCount', k.video_count,
        'channelCount', k.channel_count, 'unknownChannelVideoCount', k.unknown_channel_video_count,
        'bestRank', k.best_video_rank, 'titleCount', k.title_count, 'tagCount', k.tag_count, 'performance', to_jsonb(k)->'performance',
        'evidence', k.evidence
    ) order by k.keyword_rank) as keywords
    from everycoll.youtube_keywords k join selected_runs r on r.id = k.run_id
    where not $6::boolean and r.status = 'succeeded'
    group by k.run_id
)
select json_build_object(
    'archiveDate', (select archive_day from batch),
    'availableDates', array(select distinct archive_day from eligible_runs where status = 'succeeded' order by archive_day desc),
    'scheduledFor', (select scheduled_for from batch),
    'scopeKey', (select scope_key from batch),
    'refreshedAt', now(),
    'validUntil', (select min(expires_at) from runs where status = 'succeeded'),
    'countries', json_agg(json_build_object(
        'code', c.code, 'name', c.name, 'observedAt', r.observed_at,
        'videoTarget', r.video_target,'chartCoverage',r.parameters->'chartCoverage',
        'storedKeywords', k.keywords,'expandedChart', x.edition,
        'status', coalesce(r.status, 'missing'), 'videos', coalesce(l.videos, '[]'::json)
    ) order by c.display_order)
)::text as snapshot
from countries c
left join runs r on r.country_code = c.code
left join lists l on l.run_id = r.id
left join keyword_lists k on k.run_id = r.id
left join expanded_charts x on x.run_id = r.id
where $2::text is null or $2::text='index' or c.code=$2::text;
