import * as XLSX from 'xlsx';
import { styleReportWorkbook } from '../styled-report-workbook';
import { fixedPayGroups, fixedPayTotals, type FixedPayRow } from './fixed-pay-insights';

const amount = (n: number | null) => n == null ? null : Math.round(n * 100) / 100;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort().join(', ');
function figures(rows: FixedPayRow[]) {
  const t = fixedPayTotals(rows);
  return {
    'DA-days': t.workDays, Delivered: t.deliveries, 'C-returns': t.returns, Shipments: t.shipments,
    'Fixed / MG (₹)': amount(t.salary), 'Variable (₹)': amount(t.variable), 'Fuel (₹)': amount(t.fuel),
    'DA cost (₹)': amount(t.cost), 'CPS (₹)': amount(t.cps),
    Status: t.pending ? 'Needs input' : t.shipments ? 'Ready' : 'No shipments',
  };
}

export async function fixedPayWorkbook(rows: FixedPayRow[], from: string, to: string, sourceDate: string | null) {
  if (!rows.length) throw Error('No matching associates to export.');
  const book = XLSX.utils.book_new();
  function add(name: string, data: Record<string, unknown>[]) {
    const list = data.length ? data : [{ Note: 'No matching records for this selection.' }];
    const sheet = XLSX.utils.json_to_sheet(list);
    const keys = Object.keys(list[0]);
    sheet['!cols'] = keys.map(key => ({
      wch: Math.min(70, list.reduce((width, row) => Math.max(width, String(row[key] ?? '').length + 2), Math.max(13,key.length + 5))),
    }));
    if (data.length) sheet['!autofilter'] = {ref: sheet['!ref']!};
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  const stations = fixedPayGroups(rows,'station'), people = fixedPayGroups(rows,'associate');
  const totals = fixedPayTotals(rows);
  add('Overall', [{
    From: from, To: to, 'Shipments through': sourceDate ?? '', Stations: stations.length,
    DAs: totals.associates, ...figures(rows), 'DAs needing input': totals.pending,
    'Cost with no shipments (DAs)': totals.noVolume,
    'Cost basis': 'Fixed / MG + variable + fuel, before deductions. Excludes rent.',
    'CPS basis': 'DA cost divided by deliveries + C-returns. Blank if incomplete or no volume.',
    'Pending amounts': 'Only known amounts are included until inputs are complete.',
  }]);
  add('Stations',stations.map(g=>({
    Station:g.station,'Station name':g.items[0].stationName,Region:g.items[0].region,'Cluster / AOM':g.items[0].cluster,
    DAs:g.associates,...figures(g.items),'DAs needing input':g.pending,'Cost with no shipments (DAs)':g.noVolume,
  })));
  const identity = (r: FixedPayRow) => ({Station:r.code,Associate:r.name,'DropX ID':String(r.dropx_id)});
  add('Associates',people.map(({items})=>({
    ...identity(items[0]),Region:items[0].region,'Cluster / AOM':items[0].cluster,
    'Provider IDs':unique(items.flatMap(r=>r.provider_ids)),'Pay type':unique(items.map(r=>r.payType)),
    ...figures(items),'Pending days':new Set(items.flatMap(r=>r.pending_fixed_dates??[])).size,
    'Work dates':unique(items.flatMap(r=>r.work_dates)),'Work evidence':unique(items.flatMap(r=>r.work_bases)),
    'Cost dates':unique(items.flatMap(r=>r.cost_dates)),
  })));
  if (rows.some(r=>r.fixed_days?.length)) {
    add('Daily',fixedPayGroups(rows,'day').sort((a,b)=>a.id.localeCompare(b.id)).map(({items,label})=>({
      ...identity(items[0]),Date:label,'Pay type':unique(items.map(r=>r.payType)),
      'Provider IDs':unique(items.flatMap(r=>r.provider_ids)),'Work evidence':unique(items.flatMap(r=>r.work_bases))||'No work evidence',
      Source:unique(items.flatMap(r=>r.fixed_days?.map(d=>d.source)??[])),...figures(items),
      'Pending reasons':unique(items.flatMap(r=>r.pending_by_date?.[label]??[])),
    })));
  }
  add('Needs input', rows.flatMap(r=>(r.pending_fixed_dates??[]).flatMap(date=>{
    const reasons=r.pending_by_date?.[date];
    return (reasons?.length ? reasons : ['Reason unavailable. Refresh and check the payment setup.'])
      .map(reason=>({...identity(r),Date:date,'Pay type':r.payType,'Reason and next step':reason}));
  })));
  const periods = rows.flatMap(r=>r.periods.map(period=>({
    basis:{...identity(r),'Pay type':r.payType,From:period.from,To:period.to,'Card effective':period.card_from,Source:period.source},
    period,
  })));
  add('Pay periods',periods.map(({basis,period:p})=>({
    ...basis,Delivered:p.deliveries,'C-returns':p.customer_returns,'Fixed / MG (₹)':amount(p.salary),
    'Variable (₹)':amount(p.variable),'Fuel (₹)':amount(p.fuel),'DA cost (₹)':amount(p.salary+p.variable+p.fuel),
    'Excluded vehicle rent (₹)':amount(p.van),
  })));
  add('Rate cards',periods.flatMap(({basis,period})=>period.rates.map(r=>({
    ...basis,Component:r.label,Basis:r.basis,'Rate (₹)':r.rate,
  }))));
  add('Production',periods.flatMap(({basis,period})=>(period.production_details??[]).map(p=>({
    ...basis,Component:p.label,Category:p.bucket,Basis:p.basis,'Reported units':p.reported_units,
    'Minimum deducted':p.threshold_units,'Payable units':p.payable_units,'Rate (₹)':p.rate,'Amount (₹)':amount(p.amount),
  }))));
  return styleReportWorkbook(XLSX.write(book,{type:'array',bookType:'xlsx'}));
}
