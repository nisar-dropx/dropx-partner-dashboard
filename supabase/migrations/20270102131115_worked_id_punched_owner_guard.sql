-- Review, Daily ID usage, performer assignments, splits and Excel imports all
-- save shares under this company's allocation lock. Guard new owner decisions
-- here, not in the historical validator also used by shipment imports.
do $migration$
declare
  body text := pg_get_functiondef(
    'public.save_workforce_worked_id_review_base(uuid,uuid,uuid,uuid,date,text,text,integer,jsonb)'::regprocedure
  );
  anchor constant text := 'insert into public.workforce_worked_id_shares(review_id,company_id,source_shipment_id,owner_workforce_id,recipient_mapping_id,owner_worked,quantities,source_counts)';
  guard_sql constant text := $guard$-- worked-id-punched-owner-guard
   -- A review edit replaces all shares. Keep an unchanged prior answer on
   -- this exact report when editing a different ID or just a note. An old
   -- unconfirmed absence still requires verification before confirmation.
   if not exists (
        select 1 from jsonb_array_elements(before_json->'shares') prior_share
        where prior_share->>'source_shipment_id'=s.id::text
          and prior_share->>'owner_workforce_id'=owners[1]::text
          and prior_share->'owner_worked'=item->'owner_worked'
          and (prior_share->>'owner_worked'='true' or prior_share->>'owner_absence_confirmed'='true')
          and prior_share->'quantities'=q
      )
   then
     -- An explicit absence excludes the owner's retained balance from pay.
     -- The opposite order is guarded when saving the owner's absence.
     if (item->>'owner_worked')::boolean then
       if exists (
         select 1 from public.workforce_worked_id_reviews owner_review
         where owner_review.company_id=p_company and owner_review.workforce_id=owners[1]
           and owner_review.work_date=p_date and owner_review.decision='not_worked'
       ) then
         raise exception 'The ID owner is marked absent on %. Correct their attendance in Daily ID usage before confirming that both worked.', p_date;
       end if;
     -- Pending training holds pay temporarily. An absence here would prevent
     -- the manager from subsequently approving the trainee's attendance.
     elsif exists (
       select 1 from public.workforce_buddy_training_requests training
       where training.company_id=p_company and training.workforce_id=owners[1]
         and training.work_date=p_date and training.status='pending'
     ) then
       raise exception 'The ID owner has pending buddy training on %. Resolve the training request before marking the owner absent.', p_date;
     elsif not exists (
       select 1 from public.workforce_worked_id_reviews owner_review
       where owner_review.company_id=p_company and owner_review.workforce_id=owners[1]
         and owner_review.work_date=p_date and owner_review.decision='not_worked'
         -- Rejecting training also writes not_worked. Only a later explicit
         -- attendance decision can verify the absence of a punched trainee.
         and not exists (
           select 1 from public.workforce_buddy_training_requests training
           where training.company_id=p_company and training.workforce_id=owners[1]
             and training.work_date=p_date and training.status='rejected'
             and training.review_version=owner_review.version
         )
     ) and exists (
       select 1 from public.workforce owner_worker
       join public.worked_id_biometric_events punch on punch.company_id=owner_worker.company_id
         and punch.punch_date=p_date and punch.source='biometric'
         and coalesce(punch.account_id,punch.field_executive_id,punch.contractor_id,punch.employee_id)
             in (owner_worker.id,owner_worker.source_profile_id)
       where owner_worker.company_id=p_company and owner_worker.id=owners[1]
     ) then
       raise exception 'The ID owner has a biometric punch on %. Review their day in Daily ID usage first. Mark absent only if verified, or keep their attendance if they worked.', p_date;
     end if;
   end if;
   $guard$;
begin
  if strpos(body,'-- worked-id-punched-owner-guard') > 0 then return; end if;
  if array_length(string_to_array(body,anchor),1) is distinct from 2
     or strpos(body,'before_json')=0 or strpos(body,'owners[1]')=0
     or strpos(body,'public.lock_workforce_payment_allocation_company(p_company)')=0 then
    raise exception 'Worked ID share save changed. Check the owner and report guard before applying.';
  end if;
  execute replace(body,anchor,guard_sql || anchor);
end $migration$;
