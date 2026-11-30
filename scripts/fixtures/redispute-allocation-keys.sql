CREATE OR REPLACE FUNCTION public.nl_recovery_key(p_month text, p_case text, p_ref text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
 select p_month||'|'||p_case||'|'||p_ref
$function$;
CREATE OR REPLACE FUNCTION public.nl_recovery_alloc_keys(p_month text, p_case text, p_alloc jsonb)
 RETURNS TABLE(recovery_key text, installment_no integer, amount numeric)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
 select nl_recovery_key(p_month,p_case,p_alloc->>'ref'),null::int,
  round(coalesce(p_alloc->>'payroll_amount',p_alloc->>'amount')::numeric,2)
 where jsonb_array_length(coalesce(p_alloc->'installments','[]'))=0
 union all
 select nl_recovery_key(p_month,p_case,p_alloc->>'ref')||'|'||(i->>'n'),(i->>'n')::int,round((i->>'amount')::numeric,2)
 from jsonb_array_elements(coalesce(p_alloc->'installments','[]')) i
$function$;
