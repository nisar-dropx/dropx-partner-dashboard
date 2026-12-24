import type {BonusRules} from '../lib/da-attendance-rate-card';
export function DaBonusRules({rules,onChange}:{rules:BonusRules;onChange:(r:BonusRules)=>void}) {
  function field(name:Exclude<keyof BonusRules,'cutoff'|'reward'>,label:string,max:number) {
    const money=name==='bonus';
    return <label>{label}<input type="number" required min={money?0.01:0} max={max} step={money?0.01:1}
      value={Number.isFinite(rules[name])?rules[name]/(money?100:1):''}
      onChange={e=>{const n=e.target.valueAsNumber;onChange({...rules,[name]:money?Math.round(n*100):n})}}/></label>;
  }
  return <>
    <label>Bonus basis<select value={rules.reward??'delivery'} onChange={e=>onChange({...rules,reward:e.target.value as BonusRules['reward']})}>
      <option value="delivery">Per delivery</option><option value="day">Per attended day</option><option value="monthly">Flat monthly</option>
    </select></label>
    {field('bonus','Bonus amount (₹)',10000)}
    <label>Report by · IST<input type="time" required value={rules.cutoff} onChange={e=>onChange({...rules,cutoff:e.target.value})}/></label>
    {field('maxLate','Late days allowed',31)}
    {field('attendancePct','Attendance %',100)}
    {field('maxAbsent','Absences allowed',31)}
    {field('minimumDays','Minimum days',31)}
  </>;
}
