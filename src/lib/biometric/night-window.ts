// Anchor evidence to an approved overnight roster, in IST. A first scan well
// before the scheduled end can be a late start after midnight. An isolated
// scan near checkout is ambiguous and stays on its calendar date for review.
export function rosterNight(previousDate:string, start:string, end:string, at:number,
  prior:number[], maximum:number, pairing:number) {
  const startMs = Date.parse(previousDate+"T"+start.slice(0,5)+":00+05:30");
  const endMs = Date.parse(previousDate+"T"+end.slice(0,5)+":00+05:30")+86400000;
  const midnight = Date.parse(previousDate+"T00:00:00+05:30")+86400000;
  if (!(startMs < midnight && endMs > midnight && endMs-startMs < 86400000)) return null;
  const limit=Math.min(maximum,pairing)*60000;
  if (!(limit>0 && at>=midnight && at<=endMs+Math.min(90,pairing)*60000)) return false;
  if (!prior.length) {
    return at<midnight+180*60000 && at-startMs<=Math.min(180,pairing,maximum)*60000 && endMs-at>=120*60000;
  }
  // Use the first scan in the actual shift window. Never bridge a preceding
  // morning or a second evening by measuring from an arbitrary last scan.
  const anchor=prior[0];
  return anchor>=startMs-180*60000 && at>anchor && at-anchor<=limit;
}

// A second scan near the start can otherwise turn the real morning end
// into In2. Keep all physical scans in order. Close the trailing odd scan
// only for biometric evidence spanning midnight near an approved shift end.
export function closesOddNight(workDate:string, start:string, end:string, times:string[]) {
  if (times.length!==3 || end.slice(0,5)>=start.slice(0,5)) return false;
  const finish=Date.parse(workDate+"T"+end.slice(0,5)+":00+05:30")+86400000;
  const first=Date.parse(times[0]),last=Date.parse(times[times.length-1]);
  const midnight=Date.parse(workDate+"T00:00:00+05:30")+86400000;
  return Date.parse(times[1])-first<=15*60000 && first<midnight && last>=midnight && Math.abs(last-finish)<=90*60000 &&
    Date.parse(times[times.length-2])<midnight && first>=Date.parse(workDate+"T"+start.slice(0,5)+":00+05:30")-180*60000;
}

// A long morning-to-evening pair followed by a morning "in" one night
// later is unsafe evidence for starting phone duty. Leave attendance alone.
type Scan = { punch_date:string; punch_time:string; punch_label:string; calculated:boolean };
export function suspectMorningReversal([current,evening,morning]: Scan[], maximum:number) {
  if (!current?.calculated || !evening?.calculated || !morning?.calculated ||
      current.punch_label!=="In1" || evening.punch_label!=="Out1" || morning.punch_label!=="In1" ||
      evening.punch_date!==morning.punch_date) return false;
  const midnight = Date.parse(current.punch_date+"T00:00:00+05:30");
  const now = Date.parse(current.punch_time), end = Date.parse(evening.punch_time), start = Date.parse(morning.punch_time);
  const hour = 3600000;
  return now>=midnight+4*hour && now<=midnight+10*hour &&
    end>=midnight-6*hour && end<midnight && start>=midnight-20*hour && start<=midnight-14*hour &&
    end-start>maximum*60000 && now-end<=maximum*60000;
}
