import Link from "next/link";
import { VendorFleetDirectory, type VendorFleetVehicle } from "@/components/vendor-fleet-directory";
import { VendorStatementReview } from "@/components/vendor-statement-review";
import { readAllRows } from "@/lib/supabase-pagination";
import { vendorOutstanding, type calculateVendorStatement } from "@/lib/vendor-statement";
import { AppShell } from "@/components/app-shell";
import { PageHead } from "@/components/page-head";
import { SubmitButton } from "@/components/submit-button";
import { VendorWorkspaceNavigation, type VendorSection } from "@/components/vendor-workspace-navigation";
import { createVendorContract, generateVendorBillingCycle, saveVendorCategory, submitVendorBillingCycle } from "@/app/vendors/actions";
import { requirePagePermission } from "@/lib/authorization";
import { requireCompanyId } from "@/lib/company-scope";
import { supabaseAdmin } from "@/lib/supabase-admin";

type Category = {
  id: string;
  code: string;
  name: string;
  operating_model: "fleet_attendance" | "biometric_attendance" | "fixed_contract";
  allowed_payout_months: number[];
  requires_invoice: boolean;
  payment_head_id: string | null;
  is_active: boolean;
  sort_order: number;
};

type Contract = {
  id: string;
  contract_no: string;
  category_id: string;
  vendor_id: string;
  location_id: string;
  fleet_vehicle_id: string | null;
  payout_frequency_months: number;
  rate_type: string;
  rate_amount: number;
  attendance_source: string;
  payment_contact_id: string;
  payment_head_id: string;
  terms: { secondary_hourly_rate?: number };
  invoice_required: boolean;
  status: string;
  start_date: string;
  end_date: string | null;
  next_period_start: string;
  vendors: { full_name: string; dropx_id: string | null } | { full_name: string; dropx_id: string | null }[] | null;
  stations: { station_code: string } | { station_code: string }[] | null;
  fleet_vehicles: { vehicle_no: string } | { vehicle_no: string }[] | null;
  vendor_service_categories: { name: string; code: string } | { name: string; code: string }[] | null;
};

type Cycle = {
  id: string;
  contract_id: string;
  period_start: string;
  period_end: string;
  expected_units: number;
  present_units: number;
  absent_units: number;
  gross_amount: number;
  deduction_amount: number;
  payable_amount: number;
  status: string;
  invoice_number: string | null;
  payment_request_id: string | null;
  reviewed_at: string | null;
  updated_at: string;
  invoice_total: number | null;
  withholding_amount: number;
  attendance_snapshot: ReturnType<typeof calculateVendorStatement> | null;
  payment_requests: { request_no: string; status: string; approval_status: string; bank_paid_amount: number | null; amount: number; processing_started_at: string | null } | { request_no: string; status: string; approval_status: string; bank_paid_amount: number | null; amount: number; processing_started_at: string | null }[] | null;
};

function firstRelation<T>(value: T | T[] | null | undefined) {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

function money(value: number | string | null | undefined) {
  return `₹${Number(value ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

function frequencyLabel(months: number) {
  return months === 1 ? "Monthly" : months === 3 ? "Every 3 months" : months === 6 ? "Every 6 months" : "Yearly";
}

function categoryForSection(section: VendorSection) {
  return section === "van" ? "VAN_VENDOR"
    : section === "security" ? "SECURITY_GUARD"
      : section === "housekeeping" ? "HOUSEKEEPING"
        : section === "pest" ? "PEST_CONTROL" : null;
}

function statusTone(status: string) {
  return ["active", "paid", "approved", "processed"].includes(status.toLowerCase()) ? "success"
    : ["returned", "rejected", "cancelled", "terminated"].includes(status.toLowerCase()) ? "danger" : "warning";
}

function VendorSummary({ categories, contracts, cycles }: { categories: Category[]; contracts: Contract[]; cycles: Cycle[] }) {
  const activeContracts = contracts.filter(contract => contract.status === "active").length;
  const pending = cycles.filter(cycle => !["paid", "cancelled", "rejected"].includes(cycle.status));
  const balances = pending.map(cycle => { const payment = firstRelation(cycle.payment_requests); return vendorOutstanding(Number(payment?.amount ?? cycle.payable_amount), Number(payment?.bank_paid_amount ?? 0), Boolean(payment?.processing_started_at)); });
  return (
    <section className="vendor-kpis" aria-label="Vendor lifecycle summary">
      <article><span>Service categories</span><strong>{categories.filter(row => row.is_active).length}</strong><small>Configured in master</small></article>
      <article><span>Active contracts</span><strong>{activeContracts}</strong><small>Across locations</small></article>
      <article><span>Ready invoices</span><strong>{cycles.filter(cycle => cycle.status === "ready").length}</strong><small>Awaiting upload/submission</small></article>
      <article><span>Pending payments</span><strong>{pending.length}</strong><small>{money(balances.reduce((sum, row) => sum + row.outstanding, 0))}</small></article>
    </section>
  );
}

function CategoryCards({ categories, contracts }: { categories: Category[]; contracts: Contract[] }) {
  const hrefByCode: Record<string, VendorSection> = { VAN_VENDOR: "van", SECURITY_GUARD: "security", HOUSEKEEPING: "housekeeping", PEST_CONTROL: "pest" };
  return (
    <section className="vendor-category-grid">
      {categories.map(category => {
        const count = contracts.filter(contract => contract.category_id === category.id && contract.status === "active").length;
        return <Link className="vendor-category-card" href={`/vendors?section=${hrefByCode[category.code] ?? "contracts"}`} key={category.id}>
          <div><span>{category.operating_model === "fixed_contract" ? "Contract service" : "Attendance service"}</span><h2>{category.name}</h2></div>
          <strong>{count}</strong><small>active contract{count === 1 ? "" : "s"}</small>
        </Link>;
      })}
    </section>
  );
}

function ContractForm({
  categories, contacts, defaultCategory, heads, locations, vehicles, vendors, selectedVehicle, editContract
}: {
  selectedVehicle?: VendorFleetVehicle | null;
  editContract?: Contract | null;
  categories: Category[];
  contacts: { id: string; account_holder_name: string; bank_account_no: string | null }[];
  defaultCategory?: Category | null;
  heads: { id: string; code: string; name: string }[];
  locations: { id: string; station_code: string; station_name: string | null }[];
  vehicles: { id: string; vehicle_no: string; station_code: string; vendor_id: string | null }[];
  vendors: { id: string; full_name: string; dropx_id: string | null }[];
}) {
  const categoryOptions = defaultCategory ? [defaultCategory] : categories.filter(category => category.is_active);
  return (
    <section className="panel vendor-contract-form" id="vendor-contract-form">
      <div className="panel-head"><div><h2>Activate service contract</h2><p className="subtle">Choose the attendance method and rate for this agreement. Fixed monthly vans deduct only confirmed exceptions.</p></div><Link className="button secondary" href="/master/contacts">Add / verify bank account</Link></div>
      <form action={createVendorContract} className="panel-body form-grid four" key={editContract?.id ?? selectedVehicle?.id ?? "new"}>
        <input type="hidden" name="contract_id" value={editContract?.id ?? ""}/>
        <input type="hidden" name="return_section" value={defaultCategory ? ({ VAN_VENDOR: "van", SECURITY_GUARD: "security", HOUSEKEEPING: "housekeeping", PEST_CONTROL: "pest" }[defaultCategory.code] ?? "contracts") : "contracts"} />
        <label>Service category<select className="select" name="category_id" defaultValue={editContract?.category_id ?? defaultCategory?.id ?? ""} required>{!defaultCategory ? <option value="">Select category</option> : null}{categoryOptions.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label>Vendor<select className="select" name="vendor_id" defaultValue={editContract?.vendor_id ?? selectedVehicle?.vendor_id ?? ""} required><option value="">Select vendor</option>{vendors.map(row => <option key={row.id} value={row.id}>{row.full_name} {row.dropx_id ? `· ${row.dropx_id}` : ""}</option>)}</select></label>
        <label>Location<select className="select" name="location_id" defaultValue={editContract?.location_id ?? locations.find(row => row.station_code === selectedVehicle?.station_code)?.id ?? ""} required><option value="">Select station</option>{locations.map(row => <option key={row.id} value={row.id}>{row.station_code} · {row.station_name ?? ""}</option>)}</select></label>
        <label>Contract number<input className="field" name="contract_no" defaultValue={editContract?.contract_no ?? (selectedVehicle ? `VAN-${selectedVehicle.vehicle_no}` : "")} placeholder="Agreement / PO number" required /></label>
        <label>Start date<input className="field" name="start_date" defaultValue={editContract?.start_date ?? ""} type="date" required /></label>
        <label>End date <span className="subtle">optional</span><input className="field" name="end_date" defaultValue={editContract?.end_date ?? ""} type="date" /></label>
        <label>Payout frequency<select className="select" name="payout_frequency_months" defaultValue={editContract?.payout_frequency_months ?? 1} required>{[1,3,6,12].filter(month => !defaultCategory || defaultCategory.allowed_payout_months.includes(month)).map(month => <option key={month} value={month}>{frequencyLabel(month)}</option>)}</select></label>
        <label>Rate basis<select className="select" name="rate_type" defaultValue={editContract?.rate_type ?? (selectedVehicle?.rent_period === "daily" ? "daily_attendance" : "fixed_cycle")}><option value="fixed_cycle">Fixed per service period</option><option value="daily_attendance">Per service day</option><option value="hourly">Per service hour</option><option value="per_visit">Per service visit</option></select></label>
        <label>Contract rate<input className="field" min="0" name="rate_amount" defaultValue={editContract?.rate_amount ?? selectedVehicle?.rent_amount ?? ""} step="0.01" type="number" required /></label>
        <label>Verified bank beneficiary<select className="select" name="payment_contact_id" defaultValue={editContract?.payment_contact_id ?? ""} required><option value="">Select verified account</option>{contacts.map(row => <option key={row.id} value={row.id}>{row.account_holder_name} · ••••{row.bank_account_no?.slice(-4)}</option>)}</select></label>
        <label>Payment head<select className="select" name="payment_head_id" defaultValue={editContract?.payment_head_id ?? defaultCategory?.payment_head_id ?? ""} required><option value="">Select configured head</option>{heads.map(row => <option key={row.id} value={row.id}>{row.name} · {row.code}</option>)}</select></label>
        <label>Fleet vehicle {defaultCategory?.operating_model === "fleet_attendance" ? "" : <span className="subtle">van only</span>}<select className="select" name="fleet_vehicle_id" defaultValue={editContract?.fleet_vehicle_id ?? selectedVehicle?.id ?? ""}><option value="">Not applicable</option>{vehicles.map(row => <option key={row.id} value={row.id}>{row.vehicle_no} · {row.station_code}</option>)}</select></label>
        <label>Attendance / service method<select className="select" name="attendance_source" defaultValue={editContract?.attendance_source ?? "manual"}><option value="manual">Manual records / confirmed absence exceptions</option><option value="biometric">Biometric with reviewed corrections</option><option value="fleet">Fleet daily attendance</option><option value="none">Fixed service — invoice review</option></select></label>
        <label>Combined invoice: housekeeping hourly rate<input className="field" name="secondary_hourly_rate" type="number" min="0" step="0.01" defaultValue={editContract?.terms?.secondary_hourly_rate ?? 0}/><small>For agency contracts with housekeeping on the same invoice. Leave 0 otherwise.</small></label>
        <div className="form-actions"><SubmitButton className="button primary" pendingText="Activating">{editContract ? "Save contract details" : "Activate contract"}</SubmitButton></div>
      </form>
    </section>
  );
}

function ContractsTable({ contracts, cycles, returnSection, canEdit }: { contracts: Contract[]; cycles: Cycle[]; returnSection: VendorSection; canEdit: boolean }) {
  return (
    <section className="panel vendor-contract-list">
      <div className="panel-head"><div><h2>Contracts and billing</h2><p className="subtle">Review the closed service period and ad hoc replacements, match the invoice, then submit to Finance.</p></div></div>
      <div className="vendor-contract-stack">
        {contracts.length ? contracts.map(contract => {
          const vendor = firstRelation(contract.vendors);
          const station = firstRelation(contract.stations);
          const category = firstRelation(contract.vendor_service_categories);
          const vehicle = firstRelation(contract.fleet_vehicles);
          const contractCycles = cycles.filter(cycle => cycle.contract_id === contract.id);
          return <article className="vendor-contract-row" key={contract.id}>
            <div className="vendor-contract-head">
              <div><span className="eyebrow">{category?.name ?? "Vendor service"}</span><h3>{vendor?.full_name ?? "Vendor"}</h3><p>{contract.contract_no} · {station?.station_code ?? "-"}{vehicle ? ` · ${vehicle.vehicle_no}` : ""}</p></div>
              <div className="vendor-contract-meta"><span className={`vendor-status ${statusTone(contract.status)}`}>{contract.status}</span><strong>{money(contract.rate_amount)}</strong><small>{contract.rate_type === "daily_attendance" ? "per marked day" : frequencyLabel(contract.payout_frequency_months)}</small></div>
              {canEdit ? <form action={generateVendorBillingCycle}><input type="hidden" name="contract_id" value={contract.id}/><input type="hidden" name="return_section" value={returnSection}/><SubmitButton className="button secondary" pendingText="Calculating" confirmMessage="Create the next vendor billing cycle?" confirmTitle="Generate billing cycle" confirmDescription="Service records and replacement requests are captured for review. Fixed monthly contracts deduct confirmed absence only.">Generate statement</SubmitButton></form> : null}
              {canEdit && !contractCycles.length ? <Link className="button secondary" href={`/vendors?section=${returnSection}&contract=${contract.id}#vendor-contract-form`}>Edit contract</Link> : null}
            </div>
            {contractCycles.length ? <div className="vendor-cycle-list">{contractCycles.map(cycle => {
              const payment = firstRelation(cycle.payment_requests);
              const paid = Number(payment?.bank_paid_amount ?? (["paid", "processed"].includes(payment?.status?.toLowerCase() ?? "") ? payment?.amount ?? 0 : 0));
              const balance = vendorOutstanding(Number(payment?.amount ?? cycle.payable_amount), paid, Boolean(payment?.processing_started_at));
              return <div key={cycle.id}><div className="vendor-cycle-row">
                <div><strong>{cycle.period_start} → {cycle.period_end}</strong><small>{cycle.present_units} payable units · {cycle.absent_units} deduction units</small></div>
                <div><span>Gross {money(cycle.gross_amount)}</span><small>Deduction {money(cycle.deduction_amount)}</small></div>
                <div><strong>{money(balance.outstanding)} outstanding</strong><small>Paid {money(paid)} · Processing {money(balance.inProcess)}</small><span className={`vendor-status ${statusTone(payment?.status ?? cycle.status)}`}>{payment ? `${payment.request_no} · ${payment.approval_status}` : cycle.status}</span></div>
                {canEdit && cycle.status === "ready" && cycle.reviewed_at ? <form action={submitVendorBillingCycle} className="vendor-invoice-form">
                  <input type="hidden" name="cycle_id" value={cycle.id}/><input type="hidden" name="return_section" value={returnSection}/>
                  <input className="field" name="invoice_number" placeholder="Invoice no." required/>
                  <input className="field" name="invoice" type="file" accept="application/pdf,image/png,image/jpeg" required/>
                  <label>Tax on invoice<input className="field" name="tax_amount" type="number" min="0" step="0.01" defaultValue="0" required/></label>
                  <label>Withholding<input className="field" name="withholding_amount" type="number" min="0" step="0.01" defaultValue="0" required/></label>
                  <label>Invoice total including tax<input className="field" name="invoice_total" type="number" min="0" step="0.01" defaultValue={cycle.payable_amount} required/></label>
                  <input className="field" name="remarks" placeholder="Remarks" required/>
                  <SubmitButton className="button primary" pendingText="Submitting">Match invoice & submit to Finance</SubmitButton>
                </form> : payment ? <Link className="button secondary" href={`https://fin.dropxlogistics.com/payments/requests?view=${cycle.payment_request_id}`}>Open payment</Link> : null}
              </div><VendorStatementReview cycle={cycle} contract={contract} section={returnSection} canEdit={canEdit}/></div>;
            })}</div> : <p className="vendor-empty-inline">No billing cycle generated yet. A cycle can be generated only after its period closes.</p>}
          </article>;
        }) : <div className="empty-state"><strong>No service contracts yet.</strong><p>Add a vendor in the register, verify its bank account, then activate a contract.</p></div>}
      </div>
    </section>
  );
}

function ServiceMaster({ categories, heads }: { categories: Category[]; heads: { id: string; code: string; name: string }[] }) {
  return (
    <section className="vendor-master-grid">
      {categories.map(category => <form action={saveVendorCategory} className="panel vendor-master-card" key={category.id}>
        <input type="hidden" name="id" value={category.id}/><input type="hidden" name="return_section" value="master"/>
        <div className="panel-head"><div><p className="eyebrow">{category.code}</p><h2>{category.name}</h2></div><span className={`vendor-status ${category.is_active ? "success" : "danger"}`}>{category.is_active ? "Active" : "Disabled"}</span></div>
        <div className="panel-body form-grid two">
          <label>Name<input className="field" name="name" defaultValue={category.name} required/></label>
          <label>Code<input className="field" name="code" defaultValue={category.code} required/></label>
          <label>Operating model<select className="select" name="operating_model" defaultValue={category.operating_model}><option value="fleet_attendance">Fleet daily marks</option><option value="biometric_attendance">Biometric attendance</option><option value="fixed_contract">Fixed contract</option></select></label>
          <label>Payment head<select className="select" name="payment_head_id" defaultValue={category.payment_head_id ?? ""}><option value="">Needs configuration</option>{heads.map(row => <option key={row.id} value={row.id}>{row.name} · {row.code}</option>)}</select></label>
          <fieldset className="vendor-frequency-field"><legend>Allowed payout cycles</legend>{[1,3,6,12].map(month => <label key={month}><input defaultChecked={category.allowed_payout_months.includes(month)} name="allowed_payout_months" type="checkbox" value={month}/>{frequencyLabel(month)}</label>)}</fieldset>
          <label className="checkbox-row"><input defaultChecked={category.requires_invoice} name="requires_invoice" type="checkbox"/> Invoice required</label>
          <label>Status<select className="select" name="is_active" defaultValue={String(category.is_active)}><option value="true">Active</option><option value="false">Disabled</option></select></label>
          <input name="sort_order" type="hidden" value={category.sort_order}/>
          <div className="form-actions"><SubmitButton className="button primary">Save category</SubmitButton></div>
        </div>
      </form>)}
      <form action={saveVendorCategory} className="panel vendor-master-card">
        <input type="hidden" name="return_section" value="master"/>
        <div className="panel-head"><div><p className="eyebrow">Configurable master</p><h2>Add another service</h2></div></div>
        <div className="panel-body form-grid two">
          <label>Name<input className="field" name="name" placeholder="Service name" required/></label>
          <label>Code<input className="field" name="code" placeholder="SERVICE_CODE" required/></label>
          <label>Operating model<select className="select" name="operating_model"><option value="fixed_contract">Fixed contract</option><option value="fleet_attendance">Fleet daily marks</option><option value="biometric_attendance">Biometric attendance</option></select></label>
          <label>Payment head<select className="select" name="payment_head_id"><option value="">Configure later</option>{heads.map(row => <option key={row.id} value={row.id}>{row.name} · {row.code}</option>)}</select></label>
          <fieldset className="vendor-frequency-field"><legend>Allowed payout cycles</legend>{[1,3,6,12].map(month => <label key={month}><input defaultChecked={month === 1} name="allowed_payout_months" type="checkbox" value={month}/>{frequencyLabel(month)}</label>)}</fieldset>
          <label className="checkbox-row"><input defaultChecked name="requires_invoice" type="checkbox"/> Invoice required</label>
          <input name="is_active" type="hidden" value="true"/><input name="sort_order" type="hidden" value="100"/>
          <div className="form-actions"><SubmitButton className="button primary">Add service</SubmitButton></div>
        </div>
      </form>
    </section>
  );
}

export async function VendorLifecycleWorkspace({ section, errorMessage, notice, vehicleId, contractId }: { section: VendorSection; errorMessage?: string; notice?: string; vehicleId?: string; contractId?: string }) {
  const authorization = await requirePagePermission("vendors", "access");
  const companyId = requireCompanyId(authorization);
  if (!supabaseAdmin) throw new Error("Supabase service role key is not configured.");
  const locationScope = authorization.hasAllLocationAccess ? null : new Set(authorization.locationScopeIds);
  const scoped = (query: any) => locationScope ? query.in("location_id", [...locationScope]) : query;
  const [categoryResult, vendorResult, locationResult, vehicleResult, contactResult, headResult, contractResult, cycleResult] = await Promise.all([
    supabaseAdmin.from("vendor_service_categories").select("id,code,name,operating_model,allowed_payout_months,requires_invoice,payment_head_id,is_active,sort_order").eq("company_id", companyId).order("sort_order").order("name"),
    readAllRows(scoped(supabaseAdmin.from("vendors").select("id,full_name,dropx_id,mobile,email").eq("company_id", companyId).eq("is_active", true).is("deleted_at", null)).order("id")),
    supabaseAdmin.from("stations").select("id,station_code,station_name").eq("company_id", companyId).eq("is_active", true).or("hide_from_location_list.is.null,hide_from_location_list.eq.false").order("station_code"),
    readAllRows(supabaseAdmin.from("fleet_vehicles").select("id,vehicle_no,station_code,vendor_id,vendor_name,vendor_contact_number,model,rent_amount,rent_period,deployment_date,status,fleet_vehicle_sources!inner(designations!inner(code))").eq("company_id", companyId).eq("fleet_vehicle_sources.designations.code", "VNV").order("id")),
    supabaseAdmin.from("payment_contacts").select("id,account_holder_name,bank_account_no").eq("company_id", companyId).not("verified_at", "is", null).not("bank_account_no", "is", null).order("account_holder_name"),
    supabaseAdmin.from("payment_heads").select("id,code,name").eq("company_id", companyId).eq("is_active", true).order("name"),
    readAllRows(scoped(supabaseAdmin.from("vendor_service_contracts").select("id,contract_no,category_id,vendor_id,location_id,fleet_vehicle_id,payout_frequency_months,rate_type,rate_amount,attendance_source,terms,payment_contact_id,payment_head_id,invoice_required,status,start_date,end_date,next_period_start,vendors(full_name,dropx_id),stations(station_code),fleet_vehicles(vehicle_no),vendor_service_categories(name,code)").eq("company_id", companyId)).order("id")),
    readAllRows(supabaseAdmin.from("vendor_billing_cycles").select("id,contract_id,period_start,period_end,expected_units,present_units,absent_units,gross_amount,deduction_amount,payable_amount,status,invoice_number,payment_request_id,reviewed_at,updated_at,invoice_total,withholding_amount,attendance_snapshot,payment_requests(request_no,status,approval_status,bank_paid_amount,amount,processing_started_at)").eq("company_id", companyId).order("id"))
  ]);
  const firstError = [categoryResult.error, vendorResult.error, locationResult.error, vehicleResult.error, contactResult.error, headResult.error, contractResult.error, cycleResult.error].find(Boolean);
  if (firstError) throw new Error(firstError.message);
  const categories = (categoryResult.data ?? []) as Category[];
  const contracts = (contractResult.data ?? []) as unknown as Contract[];
  const cycles = (cycleResult.data ?? []) as unknown as Cycle[];

  const locations = (locationResult.data ?? []).filter(row => !locationScope || locationScope.has(row.id));
  const stationCodes = new Set(locations.map(row => row.station_code));
  const vehicles = (vehicleResult.data ?? []).filter(row => stationCodes.has(row.station_code)) as VendorFleetVehicle[];
  const selectedVehicle = vehicles.find(row => row.id === vehicleId) ?? null;
  const scopedContracts = contracts.filter(row => !locationScope || locationScope.has(row.location_id));
  const scopedContractIds = new Set(scopedContracts.map(row => row.id));
  const scopedCycles = cycles.filter(row => scopedContractIds.has(row.contract_id));
  const categoryCode = categoryForSection(section);
  const selectedCategory = categoryCode ? categories.find(row => row.code === categoryCode) ?? null : null;
  const visibleContracts = selectedCategory ? scopedContracts.filter(row => row.category_id === selectedCategory.id) : scopedContracts;
  const visibleContractIds = new Set(visibleContracts.map(row => row.id));
  const visibleCycles = scopedCycles.filter(row => visibleContractIds.has(row.contract_id));
  const editContract = scopedContracts.find(row => row.id === contractId && !scopedCycles.some(cycle => cycle.contract_id === row.id)) ?? null;
  const canEdit = Boolean(authorization.permissions.vendors?.canEdit && !authorization.readOnly);

  return (
    <AppShell active="Vendors" pageCode="vendors">
      <PageHead eyebrow="Vendor operations" title="Vendor lifecycle" subtitle="Register, contract, measure service, submit invoice, approve and process payment in one traceable flow." />
      <VendorWorkspaceNavigation active={section}/>
      {errorMessage || notice ? <section className={`panel message-panel ${errorMessage ? "error" : "success"}`}><div className="panel-body"><strong>{errorMessage ? "Action required" : "Completed"}</strong><p className="subtle" style={{ marginTop: 6 }}>{errorMessage ?? notice}</p></div></section> : null}
      <VendorSummary categories={categories} contracts={scopedContracts} cycles={scopedCycles}/>
      {section === "overview" ? <>
        <CategoryCards categories={categories.filter(row => row.is_active)} contracts={scopedContracts}/>
        <section className="panel"><div className="panel-body"><h2>{vehicles.length} van vendor vehicles available from Fleet</h2><p>Review vendor details and attendance methods before setting up their payment agreements.</p><Link className="button primary" href="/vendors?section=van">Review Fleet vendors</Link> <Link className="button secondary" href="/vendors?section=register">Add agency vendor</Link></div></section>
        <section className="panel"><div className="panel-head"><h2>How a vendor payment moves</h2></div><div className="panel-body vendor-flow"><span>1 · Register vendor</span><i>→</i><span>2 · Verify bank</span><i>→</i><span>3 · Activate contract</span><i>→</i><span>4 · Attendance / invoice</span><i>→</i><span>5 · Manager approvals</span><i>→</i><span>6 · Finance processing</span></div></section>
      </> : null}
      {selectedCategory ? <>
        <section className="panel vendor-service-intro"><div className="panel-body"><div><p className="eyebrow">{selectedCategory.code}</p><h2>{selectedCategory.name}</h2><p className="subtle">{selectedCategory.operating_model === "fixed_contract" ? "Fixed contract billing with flexible monthly, 3-month, 6-month or yearly cycles as enabled in master." : "Select manual exception review, Fleet attendance or biometric records per agreement. Validate replacement trips before Finance handoff."}</p></div><Link className="button secondary" href="/vendors?section=master">Configure service</Link></div></section>
        {section === "van" ? <VendorFleetDirectory vehicles={vehicles} vendors={vendorResult.data ?? []} contracts={scopedContracts} canEdit={canEdit}/> : null}
        {canEdit ? <ContractForm categories={categories} contacts={contactResult.data ?? []} defaultCategory={selectedCategory} heads={headResult.data ?? []} locations={locations} vehicles={vehicles} selectedVehicle={selectedVehicle} editContract={editContract} vendors={vendorResult.data ?? []}/> : null}
        <ContractsTable contracts={visibleContracts} cycles={visibleCycles} returnSection={section} canEdit={canEdit}/>
      </> : null}
      {section === "contracts" ? <>{canEdit ? <ContractForm categories={categories} contacts={contactResult.data ?? []} heads={headResult.data ?? []} locations={locations} vehicles={vehicles} selectedVehicle={selectedVehicle} editContract={editContract} vendors={vendorResult.data ?? []}/> : null}<ContractsTable contracts={visibleContracts} cycles={visibleCycles} returnSection="contracts" canEdit={canEdit}/></> : null}
      {section === "master" ? canEdit ? <ServiceMaster categories={categories} heads={headResult.data ?? []}/> : <section className="panel"><div className="panel-body">You have view-only access to the vendor service master.</div></section> : null}
    </AppShell>
  );
}
