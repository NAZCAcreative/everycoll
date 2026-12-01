with eligible as (
    select r.*, (r.observed_at at time zone 'Asia/Seoul')::date as archive_day
    from everycoll.collection_runs r
    where r.dataset='live' and r.source='category_top' and r.platform='youtube' and r.access_scope='public'
      and r.country_code=$2::text and r.expires_at > now() and (r.dashboard_allowed or not $4::boolean)
), batch as (
    select scheduled_for, archive_day from eligible where status='succeeded'
      and ($1::date is null or archive_day=$1::date)
    order by archive_day desc, scheduled_for desc limit 1
), slot_runs as (
    select r.* from eligible r join batch using(scheduled_for)
    where r.status <> 'succeeded' or r.archive_day=(select archive_day from batch)
), runs as (
    select * from slot_runs where $5::text is null or scope_key=$5::text
), chosen as (select * from runs where scope_key=$3::text), counts as (
    select r.scope_key, count(i.item_key) as n,
      case when r.parameters->>'categoryEvidenceVersion' is distinct from '2'
      then coalesce(jsonb_agg(case when i.attributes#>>'{chartOrigin,type}' = 'category'
        then jsonb_build_array(i.external_id,'category',jsonb_strip_nulls(jsonb_build_object('categoryId',i.source_category,
          'title',i.title,'duration',i.attributes#>>'{contentDetails,duration}','topicDetails',i.attributes->'topicDetails',
          'chartOrigin',i.attributes->'chartOrigin')))
        else jsonb_build_array(i.external_id,i.attributes#>>'{chartOrigin,type}') end order by i.position)
        filter (where i.item_key is not null), '[]'::jsonb) end as legacy_entries
    from runs r left join everycoll.items i on i.run_id=r.id and i.kind='video' and i.position between 1 and 100
    where r.status='succeeded' and $3::text <> 'all' group by r.scope_key, r.parameters
), keyword_counts as (
    select r.scope_key, count(*) as n from runs r join everycoll.youtube_keywords k on k.run_id=r.id
    where r.status='succeeded' and $3::text <> 'all' group by r.scope_key
), keywords as (
    select k.keyword_rank, jsonb_build_object('rank',k.keyword_rank,'term',k.term,'videoCount',k.video_count,
      'channelCount',k.channel_count,'unknownChannelVideoCount',k.unknown_channel_video_count,
      'bestRank',k.best_video_rank,'titleCount',k.title_count,'tagCount',k.tag_count,'evidence',k.evidence,
      'performance',to_jsonb(k)->'performance') as keyword
    from chosen r join everycoll.youtube_keywords k on k.run_id=r.id
    where r.status='succeeded' and k.keyword_rank between 1 and 100
), official_rows as (
    select r.scope_key, r.parameters->>'videoCategoryId' as genre, p.fetched_at, item,
      row_number() over (partition by r.scope_key order by coalesce(nullif(split_part(p.response_key,':',2),''),'1')::int, ordinal) as source_rank
    from runs r join everycoll.api_responses p on p.run_id=r.id
    cross join lateral jsonb_array_elements(p.payload->'items') with ordinality as v(item,ordinal)
    where $3::text='all' and r.status='succeeded' and r.parameters->>'regionCode'=$2::text
      and r.parameters->>'videoCategoryId' ~ '^[0-9]+$' and p.endpoint='/youtube/v3/videos'
      and p.response_key ~ '^chart(:[0-9]+)?$' and jsonb_typeof(p.payload->'items')='array'
), official_videos as (
    select scope_key, source_rank, jsonb_strip_nulls(jsonb_build_object(
      'videoId',item->>'id','title',item#>>'{snippet,title}','channelId',item#>>'{snippet,channelId}',
      'channel',item#>>'{snippet,channelTitle}','categoryId',item#>>'{snippet,categoryId}','publishedAt',item#>>'{snippet,publishedAt}',
      'tags',item#>'{snippet,tags}','thumbnail',item#>>'{snippet,thumbnails,medium,url}','topicDetails',item->'topicDetails',
      'duration',item#>>'{contentDetails,duration}','embedWidth',item#>>'{player,embedWidth}','embedHeight',item#>>'{player,embedHeight}',
      'views',item#>>'{statistics,viewCount}','likes',item#>>'{statistics,likeCount}','comments',item#>>'{statistics,commentCount}',
      'observedAt',fetched_at,'chartOrigin',jsonb_build_object('type','category','categoryId',genre,'country',$2::text,'rank',source_rank)
    )) as video
    from official_rows
    where item#>>'{status,privacyStatus}'='public' and item->>'id' is not null and item#>>'{snippet,title}' is not null
      and (item#>'{contentDetails,regionRestriction,allowed}' is null or (item#>'{contentDetails,regionRestriction,allowed}') ? $2::text)
      and not coalesce((item#>'{contentDetails,regionRestriction,blocked}') ? $2::text, false)
), videos as (
    select r.scope_key, v.position, jsonb_build_object('rank',v.position,'videoId',v.external_id,'title',v.title,
      'observedAt',v.attributes->>'statisticsObservedAt',
      'channel',c.title,'channelId',v.author_external_id,'publishedAt',v.source_published_at,
      'duration',v.attributes#>>'{contentDetails,duration}',
      'embedWidth',v.attributes#>>'{player,embedWidth}','embedHeight',v.attributes#>>'{player,embedHeight}',
      'chartOrigin',v.attributes->'chartOrigin','categoryId',v.source_category,'topicDetails',v.attributes->'topicDetails',
      'tags',v.attributes->'tags','thumbnail',v.attributes#>>'{thumbnails,medium,url}',
      'views',m.views,'likes',m.likes,'comments',m.comments) as video
    from runs r join everycoll.items v on v.run_id=r.id and v.kind='video'
    left join everycoll.items c on c.run_id=r.id and c.item_key='profile:'||v.author_external_id
    left join lateral (
        select (max(value) filter(where metric_name='statistics.viewCount'))::text as views,
               (max(value) filter(where metric_name='statistics.likeCount'))::text as likes,
               (max(value) filter(where metric_name='statistics.commentCount'))::text as comments
        from everycoll.metrics where run_id=r.id and item_key=v.item_key and metric_scope='object_total' and period='lifetime'
    ) m on true
    where r.status='succeeded' and v.position between 1 and 100
      and (r.scope_key=$3::text or ($3::text='all'
        and coalesce(v.attributes#>>'{status,privacyStatus}','public')='public'
        and (v.attributes#>'{contentDetails,regionRestriction,allowed}' is null or
             (v.attributes#>'{contentDetails,regionRestriction,allowed}') ? $2::text)
        and not coalesce((v.attributes#>'{contentDetails,regionRestriction,blocked}') ? $2::text,false) and
        (v.attributes#>>'{chartOrigin,type}'='category' or
         (v.attributes#>>'{chartOrigin,type}'='regional' and r.parameters->>'categoryEvidenceVersion'='2'))))
), market_videos as materialized (
    select scope_key, 0 as priority, source_rank as position, video from official_videos
    union all
    select v.scope_key, 1, v.position, v.video from videos v where $3::text='all'
      and not exists (select 1 from official_rows o where o.scope_key=v.scope_key and o.item->>'id'=v.video->>'videoId'
        and o.item#>>'{status,privacyStatus}' is not null)
), market as (
    select r.scope_key, jsonb_build_object('runId',r.id,'status',r.status,'observedAt',r.observed_at,
      'evidenceVersion',r.parameters->'categoryEvidenceVersion',
      'channelSearchUnavailable',r.parameters->'channelSearchUnavailable',
      'channelSearchError',r.parameters->'channelSearchError',
      'channelChecks',r.parameters->'channelChecks',
      'channelPageKeys',case when r.parameters->>'localChannelSearch' in ('1','2','3','4','5') and r.parameters->>'regionCode'=$2::text then
        (select jsonb_agg(p.response_key order by p.response_key)
         from everycoll.api_responses p where p.run_id=r.id and p.http_status=200 and (p.fetched_at at time zone 'Asia/Seoul')::date=r.archive_day
           and ((p.response_key,p.endpoint) in (('local:search','/youtube/v3/search'),('local:videos','/youtube/v3/videos'),('local:channels','/youtube/v3/channels'),
             ('local:regional-channels','/youtube/v3/channels'),('local:regional-videos','/youtube/v3/videos'),
             ('local:popular-search','/youtube/v3/search'),('local:popular-videos','/youtube/v3/videos'),('local:popular-channels','/youtube/v3/channels'),
             ('local:reference-channels','/youtube/v3/channels'),('local:reference-videos','/youtube/v3/videos'),
             ('local:discovered-videos','/youtube/v3/videos'))
             or (p.response_key ~ '^local:uploads:UC[A-Za-z0-9_-]{22}$' and p.endpoint='/youtube/v3/playlistItems')
             or (p.response_key ~ '^local:travel-uploads:UC[A-Za-z0-9_-]{22}:[0-9]+$' and p.endpoint='/youtube/v3/playlistItems')
             or (p.response_key ~ '^local:travel-videos:[0-9a-f]{24}$' and p.endpoint='/youtube/v3/videos')
             or (p.response_key ~ '^local:travel-channels:[0-9a-f]{24}$' and p.endpoint='/youtube/v3/channels'))) end,
      'videos',coalesce((select jsonb_agg(v.video order by v.priority, v.position) from market_videos v where v.scope_key=r.scope_key),'[]'::jsonb)) as chart
    from runs r where $3::text='all'
)
select (jsonb_build_object('code',$2::text,'topic',$3::text,'videoTarget',100,
    'archiveDate',(select archive_day from batch),'scheduledFor',(select scheduled_for from batch),
    'availableDates',array(select distinct archive_day from eligible where status='succeeded' order by archive_day desc),
    'validUntil',(select min(expires_at) from slot_runs where status='succeeded'))
  || case when $3::text='all' then jsonb_build_object('topics',coalesce((select jsonb_object_agg(scope_key,chart) from market),'{}'::jsonb))
  else jsonb_build_object('observedAt',(select observed_at from chosen),
    'counts',coalesce((select jsonb_object_agg(scope_key,n) from counts),'{}'::jsonb),
    'legacyEntries',coalesce((select jsonb_object_agg(scope_key,legacy_entries) from counts where legacy_entries is not null),'{}'::jsonb),
    'keywordCounts',coalesce((select jsonb_object_agg(scope_key,n) from keyword_counts),'{}'::jsonb),
    'storedKeywords',(select jsonb_agg(keyword order by keyword_rank) from keywords),
    'status',coalesce((select status from chosen),'missing'),
    'videos',coalesce((select jsonb_agg(video order by position) from videos where scope_key=$3::text),'[]'::jsonb)
  ) end)::text as snapshot;
