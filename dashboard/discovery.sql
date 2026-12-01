select coalesce(everycoll.discovery_dashboard($1::date)::text,'null') as snapshot;
