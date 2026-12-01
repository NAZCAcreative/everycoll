begin;
comment on table everycoll.youtube_keywords is 'Observed title/tag keywords ranked within one country or category chart run';
do $policy$
begin
    if exists (select 1 from pg_policies where schemaname='everycoll' and tablename='youtube_keywords'
        and policyname='collector_insert') then
        alter policy collector_insert on everycoll.youtube_keywords
            with check (exists (select 1 from everycoll.collection_runs r
                where r.id=run_id and r.dataset='live' and r.platform='youtube' and r.status='running'
                  and (r.source='most_popular' or
                       (r.source='category_top' and r.access_scope='public' and keyword_rank <= 100))));
    end if;
end;
$policy$;
commit;
