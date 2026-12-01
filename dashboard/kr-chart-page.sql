select coalesce(jsonb_agg(e.video order by e.views desc,e.position),'[]'::jsonb) as videos
from (
    select v.video,v.views,v.position
    from everycoll.kr_registered_chart_videos v join everycoll.collection_runs r on r.id=v.run_id
    where v.run_id=$1::uuid and v.position=any($2::int[]) and r.expires_at>now() and (r.dashboard_allowed or not $3::boolean)
      and r.dataset='live' and r.access_scope='public' and r.country_code in ('KR','US') and r.status='succeeded'
    order by v.views desc,v.position
) e;
