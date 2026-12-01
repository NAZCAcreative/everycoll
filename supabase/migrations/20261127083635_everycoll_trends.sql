create schema everycoll;
revoke all on schema everycoll from public, anon, authenticated;

create table everycoll.collection_runs (
    id uuid primary key default gen_random_uuid(),
    dataset text not null check (dataset in ('live', 'test')),
    platform text not null check (platform in ('x', 'tiktok', 'youtube', 'threads')),
    source text not null check (btrim(source) <> ''),
    api_version text not null check (btrim(api_version) <> ''),
    access_scope text not null check (access_scope in ('public', 'owner')),
    -- Distinguishes queries or authorized accounts within the same scheduled job.
    scope_key text not null check (btrim(scope_key) <> ''),
    country_code text check (country_code ~ '^[A-Z]{2}$'),
    reporting_window text not null check (btrim(reporting_window) <> ''),
    scheduled_for timestamptz not null,
    observed_at timestamptz,
    status text not null check (status in ('running', 'succeeded', 'failed', 'unsupported')),
    error_code text,
    expires_at timestamptz not null,
    parameters jsonb not null default '{}' check (jsonb_typeof(parameters) = 'object'),
    unique nulls not distinct
        (dataset, platform, source, access_scope, scope_key, country_code, reporting_window, scheduled_for),
    check (status <> 'succeeded' or observed_at is not null),
    check (expires_at > coalesce(observed_at, scheduled_for)),
    check (platform <> 'youtube' or access_scope <> 'public'
        or expires_at <= coalesce(observed_at, scheduled_for) + interval '720 hours'),
    check (platform <> 'threads' or source <> 'keyword_search' or country_code is null),
    check (platform <> 'threads' or source <> 'post_insights' or access_scope = 'owner')
);
create index collection_runs_expiry_idx on everycoll.collection_runs (expires_at);
create index collection_runs_chart_idx on everycoll.collection_runs
    (dataset, platform, country_code, observed_at desc) where status = 'succeeded';

create table everycoll.api_responses (
    run_id uuid not null references everycoll.collection_runs on delete cascade,
    response_key text not null check (btrim(response_key) <> ''),
    endpoint text not null check (btrim(endpoint) <> ''),
    fetched_at timestamptz not null,
    http_status smallint not null check (http_status between 100 and 599),
    payload jsonb not null,
    primary key (run_id, response_key)
);

create table everycoll.items (
    run_id uuid not null references everycoll.collection_runs on delete cascade,
    item_key text not null check (btrim(item_key) <> ''),
    kind text not null check (kind in
        ('topic', 'hashtag', 'video', 'post', 'profile', 'reply', 'media', 'track', 'playlist', 'comment')),
    external_id text check (btrim(external_id) <> ''),
    author_external_id text,
    author_handle text,
    title text,
    body_text text,
    permalink text,
    source_published_at timestamptz,
    language_code text,
    media_type text,
    source_category text,
    position integer check (position > 0),
    position_basis text check (position_basis in ('provider_rank', 'response_order')),
    attributes jsonb not null default '{}' check (jsonb_typeof(attributes) = 'object'),
    primary key (run_id, item_key),
    unique (run_id, position),
    check ((position is null) = (position_basis is null))
);
create index items_external_id_idx on everycoll.items (kind, external_id)
    where external_id is not null;

create table everycoll.item_links (
    run_id uuid not null,
    from_key text not null,
    to_key text not null,
    relation text not null check (btrim(relation) <> ''),
    primary key (run_id, from_key, relation, to_key),
    foreign key (run_id, from_key) references everycoll.items on delete cascade,
    foreign key (run_id, to_key) references everycoll.items on delete cascade,
    check (from_key <> to_key)
);
create index item_links_target_idx on everycoll.item_links (run_id, to_key);

create table everycoll.metrics (
    id bigint generated always as identity primary key,
    run_id uuid not null,
    item_key text not null,
    metric_name text not null check (btrim(metric_name) <> ''),
    value numeric not null,
    unit text not null check (btrim(unit) <> ''),
    metric_scope text not null check (metric_scope in
        ('object_total', 'account_total', 'chart_region', 'source_reported')),
    period text not null check (btrim(period) <> ''),
    period_start timestamptz,
    period_end timestamptz,
    dimensions jsonb not null default '{}' check (jsonb_typeof(dimensions) = 'object'),
    foreign key (run_id, item_key) references everycoll.items on delete cascade,
    unique nulls not distinct
        (run_id, item_key, metric_name, metric_scope, period, period_start, period_end, dimensions),
    check (period_start is null or period_end is null or period_end >= period_start)
);

create table everycoll.explanations (
    run_id uuid not null,
    item_key text not null,
    locale text not null check (btrim(locale) <> ''),
    category text,
    summary text,
    evidence_status text not null check (evidence_status in ('sourced', 'unverified')),
    evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'),
    primary key (run_id, item_key, locale),
    foreign key (run_id, item_key) references everycoll.items on delete cascade,
    check (evidence_status <> 'sourced' or
        (nullif(btrim(summary), '') is not null and
         jsonb_path_exists(evidence, '$[*].url ? (@ like_regex "^https?://[^ ]+")')))
);

alter table everycoll.collection_runs enable row level security;
alter table everycoll.api_responses enable row level security;
alter table everycoll.items enable row level security;
alter table everycoll.item_links enable row level security;
alter table everycoll.metrics enable row level security;
alter table everycoll.explanations enable row level security;
revoke all on all tables in schema everycoll from public, anon, authenticated;
revoke all on all sequences in schema everycoll from public, anon, authenticated;

-- A server-side dashboard reader can use the sanitized projection. Raw payloads,
-- owner insights and fixtures have no browser grants.
create view everycoll.live_rankings with (security_invoker = true) as
select r.platform, r.source, r.country_code, r.reporting_window, r.observed_at,
       i.position, i.position_basis, i.kind, i.external_id, i.title, i.permalink,
       i.source_category, e.category, e.summary, e.evidence_status, e.evidence
from everycoll.collection_runs r
join everycoll.items i on i.run_id = r.id
left join everycoll.explanations e
    on e.run_id = i.run_id and e.item_key = i.item_key and e.locale = 'ko'
where r.dataset = 'live' and r.access_scope = 'public' and r.status = 'succeeded'
  and r.expires_at > now() and i.position is not null;
revoke all on everycoll.live_rankings from public, anon, authenticated;

-- A run owns all stored source data, including raw pages, metrics and annotations.
create function everycoll.purge_expired_runs() returns bigint
language sql security invoker set search_path = '' as $$
    with removed as (
        delete from everycoll.collection_runs where expires_at <= now() returning id
    )
    select count(*) from removed;
$$;
revoke all on function everycoll.purge_expired_runs() from public, anon, authenticated;
