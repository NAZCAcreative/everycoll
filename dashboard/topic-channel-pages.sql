select coalesce(jsonb_agg(jsonb_build_object(
    'run_id',p.run_id,'response_key',p.response_key,'fetched_at',p.fetched_at,'payload',p.payload
) order by p.run_id,p.response_key),'[]'::jsonb) as pages
from jsonb_to_recordset($1::jsonb) as wanted(run_id uuid,response_key text)
join everycoll.api_responses p using (run_id,response_key)
join everycoll.collection_runs r on r.id=p.run_id
where r.country_code=$2::text and r.dataset='live' and r.platform='youtube' and r.source='category_top'
  and r.access_scope='public' and r.status='succeeded' and r.expires_at>now() and p.http_status=200
  and (r.dashboard_allowed or not $4::boolean)
  and (r.observed_at at time zone 'Asia/Seoul')::date=$3::date
  and (p.fetched_at at time zone 'Asia/Seoul')::date=$3::date;
