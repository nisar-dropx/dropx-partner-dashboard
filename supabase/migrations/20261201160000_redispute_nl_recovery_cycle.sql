-- Operational NL month is independent of the eventual payroll deduction month.
ALTER TABLE public.nl_case_response_windows
 ADD COLUMN IF NOT EXISTS recovery_cycle_month text
 CHECK (recovery_cycle_month IS NULL OR recovery_cycle_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

CREATE OR REPLACE FUNCTION public.nl_redispute_cycle_target(p_company uuid,p_month text,p_case text)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
 SELECT max(c.month)
 FROM public.nl_loss_month_cases original
 JOIN public.nl_loss_month_cases c ON c.company_id=original.company_id AND c.report='nl'
 WHERE original.company_id=p_company AND original.month=p_month AND original.case_key=p_case AND original.report='nl'
  AND c.source_present AND c.month>=original.month
  AND c.month<=to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM')
  AND (public.nl_case_recoverable(c.company_id,c.report,c.source_status) OR trim(c.source_status) ~* '^non[ -]?recoverable')
  AND (lower(coalesce(c.details->>'case_status','')) IN ('resolved','sla_missed','not_disputed')
    OR coalesce(c.details->'extra'->>'current_sla_stage','') NOT IN ('eDSP1','eDSP2','NL1','NL2'))
  AND NOT EXISTS(SELECT 1 FROM public.nl_loss_period_closures l WHERE l.company_id=original.company_id
   AND l.report='nl' AND l.station_code=original.station_code AND l.period=c.month);
$$;
REVOKE ALL ON FUNCTION public.nl_redispute_cycle_target(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_cycle_target(uuid,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.nl_redispute_set_cycle()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
 IF NEW.workflow_status='lost' AND NOT NEW.enabled THEN
  IF TG_OP='INSERT' OR OLD.workflow_status IS DISTINCT FROM 'lost' OR NEW.final_recorded_at IS DISTINCT FROM OLD.final_recorded_at THEN
   NEW.recovery_cycle_month:=public.nl_redispute_cycle_target(NEW.company_id,NEW.month,NEW.case_key);
  END IF;
 ELSE
  NEW.recovery_cycle_month:=NULL;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.nl_redispute_set_cycle() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS nl_redispute_set_cycle ON public.nl_case_response_windows;
CREATE TRIGGER nl_redispute_set_cycle BEFORE INSERT OR UPDATE ON public.nl_case_response_windows
 FOR EACH ROW EXECUTE FUNCTION public.nl_redispute_set_cycle();

-- Read-only fallback for earlier outcomes / outcomes recorded before an NL period opens.
CREATE OR REPLACE FUNCTION public.nl_redispute_cycle_targets(p_company uuid)
RETURNS TABLE(month text,case_key text,recovery_cycle_month text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
 SELECT w.month,w.case_key,coalesce(w.recovery_cycle_month,public.nl_redispute_cycle_target(w.company_id,w.month,w.case_key))
 FROM public.nl_case_response_windows w
 WHERE w.company_id=p_company AND w.workflow_status='lost' AND NOT w.enabled;
$$;
REVOKE ALL ON FUNCTION public.nl_redispute_cycle_targets(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_cycle_targets(uuid) TO service_role;

-- Closing the destination NL cycle must also lock its carried cases.
-- The existing original-period lock and paid-line protections still apply.
CREATE OR REPLACE FUNCTION public.nl_redispute_cycle_assert_open(p_company uuid,p_month text,p_case text)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('nl-recovery:'||p_company::text,0));
 IF EXISTS(SELECT 1 FROM public.nl_case_response_windows w
  JOIN public.nl_loss_month_cases c ON c.company_id=w.company_id AND c.month=w.month AND c.case_key=w.case_key
  JOIN public.nl_loss_period_closures l ON l.company_id=c.company_id AND l.report='nl'
   AND l.station_code=c.station_code AND l.period=w.recovery_cycle_month
  WHERE w.company_id=p_company AND w.month=p_month AND w.case_key=p_case AND w.workflow_status='lost' AND NOT w.enabled) THEN
  RAISE EXCEPTION 'This NL recovery period is finally submitted and closed. Changes are no longer allowed.';
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.nl_redispute_cycle_assert_open(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nl_redispute_cycle_assert_open(uuid,text,text) TO service_role;
DO $migration$
DECLARE definition text;
BEGIN
 definition:=pg_get_functiondef('public.nl_loss_assert_period_open(uuid,text,text)'::regprocedure);
 IF position('nl_redispute_cycle_assert_open' in definition)=0 THEN
  definition:=regexp_replace(definition,'\mbegin\M',E'begin\n perform public.nl_redispute_cycle_assert_open(p_company,p_month,p_case);','i');
  EXECUTE definition;
 END IF;
END $migration$;
