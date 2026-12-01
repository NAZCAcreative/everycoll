begin;
alter table everycoll.items drop constraint items_position_basis_check;
alter table everycoll.items add constraint items_position_basis_check
    check (position_basis in ('provider_rank','response_order','sample_views'));
commit;
