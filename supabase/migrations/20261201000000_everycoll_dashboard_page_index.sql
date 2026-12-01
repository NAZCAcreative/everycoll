-- The page manifest and full archive use the same dated, stable top-N order.
create index if not exists kr_chart_videos_rank_idx
  on everycoll.kr_chart_videos(run_id, views desc, position);
