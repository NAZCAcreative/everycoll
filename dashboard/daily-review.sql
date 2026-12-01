select jsonb_build_object(
    'day',max(review_day),'reviewedAt',max(reviewed_at),'countries',coalesce(jsonb_agg(
        jsonb_build_object('code',country_code,'target',target,'uniqueVideos',unique_videos,
            'verifiedVideos',verified_videos,'travelVideos',travel_videos,'travelChannels',travel_channels,
            'shortfall',case when verified_videos is not null then greatest(target-verified_videos,0) end,
            'videoRows',video_rows,'uniqueChannels',unique_channels,
            'reviewedTopics',reviewed_topics,'qualifiedTopics',qualified_topics,'localTravelVideos',local_travel_videos,
            'localTravelChannels',local_travel_channels,'comparableTravelVideos',comparable_travel_videos,
            'countryChart',country_chart,'topicCount',topic_count,'incompleteRuns',incomplete_runs)
        order by (country_code='KR') desc,country_code),'[]'::jsonb)
)::text as snapshot
from everycoll.youtube_daily_reviews
where review_day=coalesce($1::date,(select max(review_day) from everycoll.youtube_daily_reviews));
