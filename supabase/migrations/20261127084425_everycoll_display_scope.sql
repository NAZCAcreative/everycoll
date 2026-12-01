-- The right to retrieve a source and the right to display it are evaluated separately.
alter table everycoll.collection_runs
    add column dashboard_allowed boolean not null default false,
    add constraint dashboard_requires_public_scope
        check (not dashboard_allowed or access_scope = 'public');

create or replace view everycoll.live_rankings with (security_invoker = true) as
select r.platform, r.source, r.country_code, r.reporting_window, r.observed_at,
       i.position, i.position_basis, i.kind, i.external_id, i.title, i.permalink,
       i.source_category, e.category, e.summary, e.evidence_status, e.evidence
from everycoll.collection_runs r
join everycoll.items i on i.run_id = r.id
left join everycoll.explanations e
    on e.run_id = i.run_id and e.item_key = i.item_key and e.locale = 'ko'
where r.dataset = 'live' and r.access_scope = 'public' and r.dashboard_allowed
  and r.status = 'succeeded' and r.expires_at > now() and i.position is not null;
