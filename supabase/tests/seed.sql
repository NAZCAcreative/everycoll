-- Synthetic observations. Replaying this transaction preserves the same fixture.
do $seed$
declare
    x_kr constant uuid := 'ec011000-0000-4000-8000-000000000001';
    tt_us constant uuid := 'ec011000-0000-4000-8000-000000000002';
    yt_kr constant uuid := 'ec011000-0000-4000-8000-000000000003';
    th_search constant uuid := 'ec011000-0000-4000-8000-000000000004';
    th_owner constant uuid := 'ec011000-0000-4000-8000-000000000005';
    yt_us constant uuid := 'ec011000-0000-4000-8000-000000000006';
    th_us constant uuid := 'ec011000-0000-4000-8000-000000000007';
    th_kr constant uuid := 'ec011000-0000-4000-8000-000000000008';
    slot constant timestamptz := '2026-11-27 09:00:00+09';
    seen constant timestamptz := slot + interval '2 minutes';
    fixture_ids constant uuid[] := array[x_kr, tt_us, yt_kr, th_search, th_owner, yt_us, th_us, th_kr];
begin
    insert into everycoll.collection_runs
        (id, dataset, platform, source, api_version, access_scope, scope_key, country_code,
         reporting_window, scheduled_for, observed_at, status, expires_at, parameters)
    select f.id, 'test', f.platform, f.source, f.version, f.access_scope, f.scope_key,
           f.country_code, f.window_name, slot, seen, 'succeeded', seen + interval '7 days', f.params
    from (values
        (x_kr, 'x', 'trends_by_woeid', 'v2', 'public', 'db-smoke-v1:chart', 'KR',
         'snapshot', '{"max_trends":10}'::jsonb),
        (tt_us, 'tiktok', 'discovery_trending_list', 'v1.3', 'public', 'db-smoke-v1:chart', 'US',
         '7d', '{"country_code":"US","date_range":"7DAY","discovery_type":"HASHTAG"}'::jsonb),
        (yt_kr, 'youtube', 'most_popular', 'v3', 'public', 'db-smoke-v1:chart', 'KR',
         'snapshot', '{"regionCode":"KR","chart":"mostPopular","maxResults":10}'::jsonb),
        (th_search, 'threads', 'keyword_search', 'v1.0', 'public', 'db-smoke-v1:everycoll-demo', null,
         'snapshot', '{"q":"everycoll-demo","search_type":"TOP"}'::jsonb),
        (th_owner, 'threads', 'post_insights', 'v1.0', 'owner', 'db-smoke-v1:owner-demo', null,
         'lifetime', '{"metrics":["views","likes","replies","reposts","quotes","shares"]}'::jsonb),
        (yt_us, 'youtube', 'most_popular', 'v3', 'public', 'db-smoke-v1:chart', 'US',
         'snapshot', '{"regionCode":"US","chart":"mostPopular","maxResults":10}'::jsonb),
        (th_us, 'threads', 'trending_topics', 'v1.0', 'public', 'db-smoke-v1:chart', 'US',
         'snapshot', '{"country_code":"US"}'::jsonb)
    ) as f(id, platform, source, version, access_scope, scope_key, country_code, window_name, params)
    on conflict (dataset, platform, source, access_scope, scope_key, country_code, reporting_window, scheduled_for)
        do nothing;

    insert into everycoll.collection_runs
        (id, dataset, platform, source, api_version, access_scope, scope_key, country_code,
         reporting_window, scheduled_for, status, error_code, expires_at, parameters)
    values (th_kr, 'test', 'threads', 'trending_topics', 'v1.0', 'public', 'db-smoke-v1:chart', 'KR',
            'snapshot', slot, 'unsupported', 'unsupported_market', seen + interval '7 days', '{"country_code":"KR"}')
    on conflict (dataset, platform, source, access_scope, scope_key, country_code, reporting_window, scheduled_for)
        do nothing;

    if (select count(*) from everycoll.collection_runs where id = any(fixture_ids)
        and dataset = 'test' and scope_key like 'db-smoke-v1:%' and scheduled_for = slot) <> cardinality(fixture_ids) then
        raise exception 'Fixture identity conflict. No sample rows were committed.';
    end if;

    insert into everycoll.api_responses (run_id, response_key, endpoint, fetched_at, http_status, payload)
    values
        (x_kr, 'chart:1', '/2/trends/by/woeid/{woeid}', seen, 200,
         '{"data":[{"trend_name":"#에브리콜데모","tweet_count":3200}],"meta":{"location":{"country_code":"KR","place_type":"country"}}}'),
        (x_kr, 'posts:1', '/2/tweets/search/recent', seen, 200,
         '{"data":[{"id":"1900000000000000001","author_id":"9007199254740993001","text":"에브리콜 데모 발표","lang":"ko","public_metrics":{"impression_count":700,"like_count":13}}],"includes":{"users":[{"id":"9007199254740993001","username":"demo_x"}]}}'),
        (tt_us, 'chart:1', '/open_api/v1.3/discovery/trending_list/', seen, 200,
         '{"data":{"list":[{"hashtag_id":"7400000000000000001","hashtag_name":"everycolldemo","rank_position":1,"views":8600}]}}'),
        (tt_us, 'videos:1', '/open_api/v1.3/discovery/video_list/', seen, 200,
         '{"data":{"list":[{"hashtag_id":"7400000000000000001","top_video_list":[{"video_id":"7500000000000000101","share_url":"https://example.invalid/tiktok/demo"}]}]}}'),
        (th_search, 'search:1', '/keyword_search', seen, 200,
         '{"data":[{"id":"18900000000000001","username":"demo_threads","text":"everycoll-demo 현장","media_type":"TEXT_POST","timestamp":"2026-11-26T13:00:00Z","permalink":"https://example.invalid/threads/demo","is_reply":false}]}'),
        (th_us, 'topics:1', '/trending_topics', seen, 200,
         '{"trends":[{"trend_id":"18900000000000077","title":"Everycoll Demo Launch","description":"A simulated announcement for the database test."}]}'),
        (th_owner, 'media:1', '/{threads-media-id}', seen, 200,
         '{"id":"18900000000000001","owner":{"id":"18900000000000099"},"username":"demo_threads","media_type":"TEXT_POST","text":"everycoll-demo 현장","timestamp":"2026-11-26T13:00:00Z","permalink":"https://example.invalid/threads/demo"}'),
        (th_owner, 'insights:1', '/{threads-media-id}/insights', seen, 200,
         '{"data":[{"name":"views","period":"lifetime","values":[{"value":4321}]},{"name":"likes","period":"lifetime","values":[{"value":18}]},{"name":"replies","period":"lifetime","values":[{"value":2}]},{"name":"reposts","period":"lifetime","values":[{"value":1}]},{"name":"quotes","period":"lifetime","values":[{"value":0}]},{"name":"shares","period":"lifetime","values":[{"value":3}]}]}')
    on conflict (run_id, response_key) do nothing;

    insert into everycoll.api_responses (run_id, response_key, endpoint, fetched_at, http_status, payload)
    select id, 'chart:1', '/youtube/v3/videos', seen, 200,
           '{"items":[{"id":"DEMOvid0001","snippet":{"title":"Everycoll Demo Game","channelId":"UC_everycoll_demo","channelTitle":"Everycoll Studio","categoryId":"20","publishedAt":"2026-11-26T11:00:00Z"},"statistics":{"viewCount":"12500","commentCount":"0"}}]}'::jsonb
    from unnest(array[yt_kr, yt_us]) as fixture(id)
    on conflict (run_id, response_key) do nothing;

    insert into everycoll.items
        (run_id, item_key, kind, external_id, author_external_id, author_handle, title, body_text,
         permalink, source_published_at, language_code, media_type, source_category, position, position_basis)
    values
        (x_kr, 'trend:demo', 'topic', null, null, null, '#에브리콜데모', null,
         null, null, null, null, null, 1, 'response_order'),
        (x_kr, 'post:demo', 'post', '1900000000000000001', '9007199254740993001', 'demo_x', null,
         '에브리콜 데모 발표', null, null, 'ko', null, null, null, null),
        (x_kr, 'profile:demo', 'profile', '9007199254740993001', null, 'demo_x', null, null,
         null, null, null, null, null, null, null),
        (tt_us, 'tag:demo', 'hashtag', '7400000000000000001', null, null, '#everycolldemo', null,
         null, null, null, null, null, 1, 'provider_rank'),
        (tt_us, 'video:demo', 'video', '7500000000000000101', null, null, null, null,
         'https://example.invalid/tiktok/demo', null, null, 'video', null, null, null),
        (th_search, 'post:demo', 'post', '18900000000000001', null, 'demo_threads', null,
         'everycoll-demo 현장', 'https://example.invalid/threads/demo', '2026-11-26T13:00:00Z',
         null, 'TEXT_POST', null, null, null),
        (th_us, 'topic:demo', 'topic', '18900000000000077', null, null, 'Everycoll Demo Launch',
         'A simulated announcement for the database test.', null, null, null, null, null, 1, 'response_order'),
        (th_owner, 'post:demo', 'post', '18900000000000001', '18900000000000099', 'demo_threads',
         null, 'everycoll-demo 현장', 'https://example.invalid/threads/demo', '2026-11-26T13:00:00Z',
         null, 'TEXT_POST', null, null, null),
        (th_owner, 'profile:demo', 'profile', '18900000000000099', null, 'demo_threads', null, null,
         null, null, null, null, null, null, null),
        (yt_kr, 'channel:demo', 'profile', 'UC_everycoll_demo', null, null, 'Everycoll Studio', null,
         null, null, null, null, null, null, null)
    on conflict (run_id, item_key) do nothing;

    insert into everycoll.items
        (run_id, item_key, kind, external_id, author_external_id, title, source_published_at,
         media_type, source_category, position, position_basis)
    select id, 'video:demo', 'video', 'DEMOvid0001', 'UC_everycoll_demo', 'Everycoll Demo Game',
           '2026-11-26T11:00:00Z'::timestamptz, 'video', '20', 1, 'response_order'
    from unnest(array[yt_kr, yt_us]) as fixture(id)
    on conflict (run_id, item_key) do nothing;

    insert into everycoll.item_links (run_id, from_key, relation, to_key) values
        (x_kr, 'trend:demo', 'related_post', 'post:demo'),
        (x_kr, 'post:demo', 'authored_by', 'profile:demo'),
        (tt_us, 'tag:demo', 'featured_video', 'video:demo'),
        (yt_kr, 'video:demo', 'authored_by', 'channel:demo'),
        (th_owner, 'post:demo', 'authored_by', 'profile:demo')
    on conflict (run_id, from_key, relation, to_key) do nothing;

    insert into everycoll.metrics (run_id, item_key, metric_name, value, unit, metric_scope, period)
    values
        (x_kr, 'trend:demo', 'tweet_count', 3200, 'posts', 'source_reported', '24h'),
        (x_kr, 'post:demo', 'public_metrics.impression_count', 700, 'impressions', 'object_total', 'lifetime'),
        (x_kr, 'post:demo', 'public_metrics.like_count', 13, 'likes', 'object_total', 'lifetime'),
        (tt_us, 'tag:demo', 'views', 8600, 'views', 'chart_region', '7d'),
        (yt_kr, 'video:demo', 'statistics.viewCount', 12500, 'views', 'object_total', 'lifetime'),
        (yt_kr, 'video:demo', 'statistics.commentCount', 0, 'comments', 'object_total', 'lifetime'),
        (yt_us, 'video:demo', 'statistics.viewCount', 12500, 'views', 'object_total', 'lifetime'),
        (yt_us, 'video:demo', 'statistics.commentCount', 0, 'comments', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'views', 4321, 'views', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'likes', 18, 'likes', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'replies', 2, 'replies', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'reposts', 1, 'reposts', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'quotes', 0, 'quotes', 'object_total', 'lifetime'),
        (th_owner, 'post:demo', 'shares', 3, 'shares', 'object_total', 'lifetime')
    on conflict (run_id, item_key, metric_name, metric_scope, period, period_start, period_end, dimensions)
        do nothing;

    insert into everycoll.explanations (run_id, item_key, locale, category, summary, evidence_status, evidence)
    values
        (x_kr, 'trend:demo', 'ko', '기술', '테스트용 발표를 가리키는 예시 키워드입니다.', 'sourced',
         '[{"url":"https://example.invalid/demo/announcement","title":"테스트 발표문"}]'),
        (tt_us, 'tag:demo', 'ko', '게임', null, 'unverified', '[]'),
        (th_search, 'post:demo', 'ko', null, null, 'unverified', '[]')
    on conflict (run_id, item_key, locale) do nothing;
end;
$seed$;
