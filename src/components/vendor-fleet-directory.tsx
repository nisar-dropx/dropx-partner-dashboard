import Link from "next/link";
import { saveFleetVendor } from "@/app/vendors/actions";
import { SubmitButton } from "@/components/submit-button";

export type VendorFleetVehicle = { id: string; vehicle_no: string; station_code: string; vendor_id: string | null; vendor_name: string | null; vendor_contact_number: string | null; model: string | null; rent_amount: number | null; rent_period: string | null; deployment_date: string | null; status: string };
export function VendorFleetDirectory({ vehicles, vendors, contracts, canEdit }: { vehicles: VendorFleetVehicle[]; vendors: { id: string; full_name: string; mobile?: string; email?: string }[]; contracts: { fleet_vehicle_id: string | null; attendance_source: string; status: string }[]; canEdit: boolean }) {
  return <section className="panel"><div className="panel-head"><div><h2>Van vendors from Fleet</h2><p className="subtle">Fleet vans appear here automatically. Complete vendor contact details, then set the service agreement and verified bank beneficiary.</p></div>{canEdit ? <Link className="button secondary" href="/fleet">Add van in Fleet</Link> : null}</div>
    <div className="vendor-category-grid panel-body">{vehicles.map(vehicle => {
      const vendor = vendors.find(row => row.id === vehicle.vendor_id);
      const contract = contracts.find(row => row.fleet_vehicle_id === vehicle.id && row.status === "active");
      return <article className="panel vendor-fleet-card" key={vehicle.id}><div className="panel-body"><p className="eyebrow">{vehicle.station_code} · {vehicle.status}</p><h3>{vehicle.vendor_name || vendor?.full_name || "Vendor details needed"}</h3><p><strong>{vehicle.vehicle_no}</strong> · {vehicle.model || "Model not recorded"}</p>
        <p>Fleet rate: ₹{Number(vehicle.rent_amount ?? 0).toLocaleString("en-IN")} / {vehicle.rent_period ?? "not configured"}</p><p>Attendance: {contract ? contract.attendance_source === "manual" ? "Manual records / confirmed exceptions" : contract.attendance_source : "Choose during contract setup"}</p>
        {canEdit ? <><details><summary>{vendor ? "Edit vendor details" : "Complete vendor details"}</summary><form action={saveFleetVendor} className="form-grid"><input type="hidden" name="vehicle_id" value={vehicle.id}/><label>Vendor name<input className="field" name="full_name" defaultValue={vendor?.full_name ?? vehicle.vendor_name ?? ""} required/></label><label>Mobile<input className="field" name="mobile" defaultValue={vendor?.mobile ?? vehicle.vendor_contact_number ?? ""} required/></label><label>Email<input className="field" name="email" type="email" defaultValue={vendor?.email ?? ""} required/></label><SubmitButton className="button secondary" pendingText="Saving">Save vendor details</SubmitButton></form></details>{vehicle.vendor_id ? <Link className="button secondary" href={`/vendors?section=van&vehicle=${vehicle.id}#vendor-contract-form`}>{contract ? "View contract setup" : "Set up contract"}</Link> : null}</> : null}
      </div></article>;
    })}</div>{!vehicles.length ? <p className="panel-body">No Fleet vehicles with the Van Vendor (VNV) source are available in your station scope.</p> : null}
  </section>;
}
