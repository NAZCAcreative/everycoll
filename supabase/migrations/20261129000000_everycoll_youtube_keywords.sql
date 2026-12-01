begin;
create table everycoll.youtube_keywords (
    run_id uuid not null references everycoll.collection_runs on delete cascade,
    keyword_rank integer not null check (keyword_rank between 1 and 1000),
    term text not null check (btrim(term) <> ''),
    video_count integer not null check (video_count > 0),
    channel_count integer not null check (channel_count >= 0),
    unknown_channel_video_count integer not null check (unknown_channel_video_count >= 0),
    best_video_rank integer not null check (best_video_rank > 0),
    title_count integer not null check (title_count between 0 and video_count),
    tag_count integer not null check (tag_count between 0 and video_count),
    evidence jsonb not null check (jsonb_typeof(evidence) = 'array' and jsonb_array_length(evidence) = video_count),
    primary key (run_id, keyword_rank),
    unique (run_id, term),
    foreign key (run_id, best_video_rank) references everycoll.items (run_id, position) on delete cascade,
    check (channel_count + unknown_channel_video_count <= video_count),
    check (title_count + tag_count >= video_count)
);
comment on table everycoll.youtube_keywords is 'Observed title/tag keywords of a single country chart, ordered by Everycoll';
comment on column everycoll.youtube_keywords.evidence is 'Array of {rank, source: title|tag|both, tag?}; rank references the video position in the same run';
alter table everycoll.youtube_keywords enable row level security;
revoke all on everycoll.youtube_keywords from public, anon, authenticated;
do $grant$
begin
    if exists (select 1 from pg_roles where rolname = 'everycoll_worker') then
        grant insert on everycoll.youtube_keywords to everycoll_worker;
        create policy collector_insert on everycoll.youtube_keywords for insert to everycoll_worker
            with check (exists (select 1 from everycoll.collection_runs r
                where r.id = run_id and r.dataset = 'live' and r.platform = 'youtube'
                  and r.source = 'most_popular' and r.status = 'running'));
    end if;
end;
$grant$;
commit;
