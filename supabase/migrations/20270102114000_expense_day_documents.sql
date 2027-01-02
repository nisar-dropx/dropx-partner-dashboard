-- Keep the existing permissions, routing, approval steps and policy logic.
-- A returned claim replaces its lines (ON DELETE CASCADE on bill links).
-- Temporarily detach existing evidence inside the same transaction only.
create or replace function public.hr_save_expense_with_documents(
  payload jsonb, resubmitting boolean, documents jsonb, retained_ids uuid[]
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  company uuid := (payload->>'p_company_id')::uuid;
  claim uuid := (payload->>'p_claim_id')::uuid;
  worker uuid := (payload->>'p_worker_id')::uuid;
  actor uuid := (payload->>'p_claimant_user_id')::uuid;
  person uuid := (payload->>'p_claimant_person_id')::uuid;
  saved uuid;
  prior jsonb;
  line jsonb;
  trip jsonb;
  distance numeric;
begin
  if company is null or claim is null or worker is null or person is null or resubmitting is null then
    raise exception 'Incomplete expense identity.';
  end if;
  if resubmitting then
    perform 1 from public.hr_expense_claims c where c.id=claim and c.company_id=company
      and c.claimant_person_id=person and c.status='returned' for update;
    if not found then raise exception 'Reload the returned claim before submitting.'; end if;
  end if;
  -- Serialize simultaneous mileage claims for this person across requests.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(person::text, 142));
  for line in select value from jsonb_array_elements(payload->'p_items') loop
    trip := line#>'{finance_policy_snapshot,mileage}';
    if trip is not null then
      if trip->>'vehicle'='car' and not exists(
        select 1 from public.hr_work_assignments a
        join public.hr_engagements e on e.id=a.engagement_id and e.company_id=company
        join public.designations d on d.id=a.designation_id and d.company_id=company and d.is_active
        where a.company_id=company and a.id=(payload->>'p_assignment_id')::uuid and e.person_id=person
          and e.status='active' and a.is_primary and (now() at time zone 'Asia/Kolkata')::date between a.effective_from and coalesce(a.effective_to,'infinity'::date)
          and (d.code in ('HLM','NH','FINMGR') or (d.code='MANAGING_PARTNER' and person='e7393e16-52b4-4c9e-b105-6045ee7cbe26'))
      ) then raise exception 'Your current assignment does not allow own-car mileage.'; end if;
      distance := (trip->>'closing')::numeric - (trip->>'opening')::numeric;
      if ((trip->>'opening')::numeric >= 0 and distance > 0 and distance=(line->>'quantity')::numeric
        and distance=(trip->>'distance')::numeric and (trip->>'rate')::numeric=case trip->>'vehicle' when 'bike' then 3 when 'car' then 9 end
        and round(distance*(trip->>'rate')::numeric,2)=(line->>'amount')::numeric) is not true then
        raise exception 'Check the odometer readings and amount.';
      end if;
      if exists (select 1 from public.hr_expense_items i join public.hr_expense_claims c on c.id=i.claim_id
        where i.company_id=company and c.company_id=company and c.claimant_person_id=person
          and c.id<>claim and c.status not in ('withdrawn','rejected','returned')
          and i.expense_date=(line->>'expense_date')::date and i.finance_policy_snapshot ? 'mileage') then
        raise exception 'Personal mileage already claimed on %. Check your other claims.',line->>'expense_date';
      end if;
    end if;
  end loop;
  if resubmitting then
    delete from public.hr_expense_attachments a where a.company_id=company and a.claim_id=claim
      and not (a.id=any(retained_ids));
    select jsonb_agg(jsonb_build_object('id',a.id,'item_id',a.item_id)) into prior
      from public.hr_expense_attachments a where a.company_id=company and a.claim_id=claim and a.item_id is not null;
    update public.hr_expense_attachments a set item_id=null where a.company_id=company and a.claim_id=claim and a.item_id is not null;
    saved := public.hr_resubmit_expense_claim(company,claim,payload->>'p_worker_type',worker,actor,
      (payload->>'p_policy_id')::uuid,(payload->>'p_payment_head_id')::uuid,payload->>'p_purpose',
      (payload->>'p_trip_from')::date,(payload->>'p_trip_to')::date,payload->'p_items',payload->'p_steps');
    update public.hr_expense_attachments a set item_id=p.item_id
      from jsonb_to_recordset(prior) as p(id uuid,item_id uuid)
      where a.id=p.id and a.company_id=company and a.claim_id=claim;
  else
    saved := public.hr_submit_expense_claim(company,claim,payload->>'p_worker_type',worker,person,actor,
      (payload->>'p_assignment_id')::uuid,(payload->>'p_location_id')::uuid,(payload->>'p_designation_id')::uuid,
      (payload->>'p_policy_id')::uuid,(payload->>'p_payment_head_id')::uuid,payload->>'p_purpose',
      (payload->>'p_trip_from')::date,(payload->>'p_trip_to')::date,payload->'p_items',payload->'p_steps',
      (payload->>'p_claim_request_id')::uuid);
  end if;
  if saved is distinct from claim then raise exception 'Could not save expense claim.'; end if;
  insert into public.hr_expense_attachments(company_id,claim_id,item_id,storage_path,file_name,content_type,file_size,document_kind,uploaded_by)
    select company,claim,d.item_id,d.path,d.file_name,'application/pdf',d.size,d.kind,actor
    from jsonb_to_recordset(documents) as d(item_id uuid,path text,file_name text,size integer,kind text);
  if exists (select 1 from public.hr_expense_attachments a where a.company_id=company and a.claim_id=claim and a.item_id is not null
      and not exists(select 1 from public.hr_expense_items i where i.id=a.item_id and i.company_id=company and i.claim_id=claim))
    then raise exception 'A bill does not belong to this claim.'; end if;
  if exists (select 1 from public.hr_expense_items i join public.hr_expense_categories cat on cat.id=i.category_id
      where i.company_id=company and i.claim_id=claim and cat.code='FOOD' and not exists
      (select 1 from public.hr_expense_attachments a where a.company_id=company and a.claim_id=claim
       and a.item_id=i.id and a.document_kind='receipt' and a.file_name like 'Bill-%'))
    then raise exception 'Attach a bill to each food entry.'; end if;
  return saved;
end $$;
revoke all on function public.hr_save_expense_with_documents(jsonb,boolean,jsonb,uuid[]) from public,anon,authenticated;
grant execute on function public.hr_save_expense_with_documents(jsonb,boolean,jsonb,uuid[]) to service_role;
