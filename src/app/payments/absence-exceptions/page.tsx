import Link from 'next/link';
import {AppShell} from '@/components/app-shell';
import {PageHead} from '@/components/page-head';
import {requirePagePermission} from '@/lib/authorization';
import {DriverExceptionsViewer} from './viewer';
export const dynamic='force-dynamic';
export default async function Page(){
 await requirePagePermission('payment_reports','access');
 return <AppShell active="Finance Dashboard" pageCode="payment_reports"><PageHead eyebrow="Finance · Exceptions" title="Attendance & payout exceptions" subtitle="Check replacement-driver absence selections against station assignments, attendance and delivery activity."/><nav aria-label="Finance views" style={{display:'flex',gap:12,marginBottom:18,flexWrap:'wrap'}}><Link className="button secondary" href="/finance">Dashboard</Link><Link className="button" aria-current="page" href="/payments/absence-exceptions">Exceptions</Link><Link className="button secondary" href="/payments/adhoc-review">Ad hoc payout review</Link></nav><DriverExceptionsViewer/></AppShell>;
}
