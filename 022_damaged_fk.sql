-- 022: when a Return or Damaged tag is voided, its damaged items are removed; disposals that were already voided or
-- cancelled keep their lines but lose the link to the removed damaged item (D60).
alter table public.document_lines drop constraint document_lines_dmg_fk;
alter table public.document_lines add constraint document_lines_dmg_fk foreign key (dmg_id) references public.damaged_items (id) on delete set null;
