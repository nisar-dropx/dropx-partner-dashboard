import {processPayoutWhatsappResends} from "@/lib/payout-whatsapp-resends";
import {buildAdvanceFinanceDigest} from "@/lib/advance-finance-digest";
import {buildLossReminderDigest} from '@/lib/loss-reminder-digest';
import {LOSS_REMINDER_EVENTS} from '@/lib/loss-reminder-policy';
import {buildInsightDigest} from '@/lib/ops-pulse/insight-digest';
import {buildAmazonNowDigest} from '@/lib/amazon-now-digest';
import {buildCodPendingDigest} from '@/lib/cod-pending-digest';
import {cronAuthorized,processPortalDigests,digestDatabase,deliverPortalDigestQueue} from '@/lib/portal-digest-delivery';
import {buildReviewDigest} from '@/lib/review-digest';
import {isEddCronHost} from '@/lib/ops-pulse/edd-cron-scope';
import {processPerformanceDataUpdates} from '@/lib/performance-data-updates';
import {buildAdHocDigest} from '@/lib/adhoc-digest';
import {processHelperPayoutReviewNotifications,processPayoutReviewNotifications} from '@/lib/payout-review-notifications';
import {buildIdMappingDigest} from '@/lib/id-mapping-digest';
import {buildRegistrationDigest} from '@/lib/registration-pendency-digest';
import {buildLossRecoveryActionDigest} from '@/lib/loss-recovery-action-digest';
import {buildRosterPendencyDigest} from '@/lib/roster-pendency-digest';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const fetchCache='force-no-store';
export const maxDuration=300;
export async function GET(request:Request){
 if(!cronAuthorized(request))return Response.json({error:'Unauthorized'},{status:401});
 if(!isEddCronHost(new URL(request.url).hostname))return Response.json({skipped:'Ops Pulse only'});
 try{
  const results=await Promise.allSettled([processPortalDigests('ops','review_digest',buildReviewDigest,false),processPerformanceDataUpdates(),processPortalDigests('ops','adhoc_usage_digest',buildAdHocDigest,false),processPayoutReviewNotifications(),processHelperPayoutReviewNotifications(),processPortalDigests('ops','cod_pending_evening',buildCodPendingDigest,false),processPortalDigests('ops','cod_pending_morning',buildCodPendingDigest,false),processPortalDigests('ops','id_mapping_morning',buildIdMappingDigest,false),processPortalDigests('ops','id_mapping_afternoon',buildIdMappingDigest,false),processPortalDigests('ops','registration_pendency_morning',buildRegistrationDigest,false),processPortalDigests('ops','registration_pendency_afternoon',buildRegistrationDigest,false),processPortalDigests('ops','loss_recovery_action_digest',buildLossRecoveryActionDigest,false),processPortalDigests('ops','now_review_digest',buildAmazonNowDigest,false),processPortalDigests('ops','now_activity_digest',buildAmazonNowDigest,false),processPortalDigests('ops','now_insight_morning',buildInsightDigest,false),processPortalDigests('ops','now_insight_evening',buildInsightDigest,false),processPortalDigests('ops','roster_pendency_morning',buildRosterPendencyDigest,false),...LOSS_REMINDER_EVENTS.map(event=>processPortalDigests('ops',event,buildLossReminderDigest,false)),processPortalDigests('ops','advance_finance_daily',buildAdvanceFinanceDigest,false),processPayoutWhatsappResends()]);
  const labels=['Review digest','Performance update','Ad hoc digest','Workforce payout review','Helper payout review','Evening COD','Morning COD','Morning ID mapping','Afternoon ID mapping','Morning registration','Afternoon registration','Loss recovery actions','Amazon Now reviews','Amazon Now activities','Morning store insights','Evening store insights','Morning roster pendency',...LOSS_REMINDER_EVENTS,'Finance advance queue','Payout WhatsApp resends'];
  const reports=results.map((result,index)=>result.status==='fulfilled'?result.value:{errors:[`${labels[index]} processing failed`]});
  results.forEach(result=>{if(result.status==='rejected')console.error('Ops notification worker failed',result.reason instanceof Error?result.reason.message:'Unknown error');});
  const codEvening=reports[5],codMorning=reports[6];
  const delivery=await deliverPortalDigestQueue(digestDatabase(),'ops',{queued:0,accepted:0,uncertain:0,skipped:0,errors:[]});
  reports.push(delivery);
  if(reports.some(r=>r.errors.length))console.warn('Ops notifications completed with errors',JSON.stringify(reports));
  return Response.json({reviewDigest:reports[0],performanceDataUpdated:reports[1],adHocDigest:reports[2],payoutReview:reports[3],helperPayoutReview:reports[4],codEvening,codMorning,idMappingMorning:reports[7],idMappingAfternoon:reports[8],registrationMorning:reports[9],registrationAfternoon:reports[10],lossRecoveryActions:reports[11],nowReviews:reports[12],nowActivities:reports[13],insightMorning:reports[14],insightEvening:reports[15],rosterMorning:reports[16],lossStageReminders:reports.slice(17,23),advanceFinance:reports[23],payoutWhatsappResends:reports[24],delivery},{status:reports.some(r=>r.errors.length)?500:200});
}
 catch(error){console.error('Ops recurring notification failed',error instanceof Error?error.message:'Unknown error');return Response.json({error:'Notification processing failed. Check server logs.'},{status:500});}
}
