import {dateLabel,daysLeft} from "./deadline";
import "./deadlineBadge.css";

export function deadlineStatus(date:string,today:string){
  const days=daysLeft(date,today);
  const tone=days<0?"overdue":days===0?"today":days===1?"tomorrow":days<=3?"near":days<=7?"week":"later";
  return {days,tone};
}

export default function DeadlineBadge({date,today,compact=false,className=""}:{
  date:string; today:string; compact?:boolean; className?:string;
}) {
  const {days,tone}=deadlineStatus(date,today);
  const relative=days===0?"今天":days===1?"明天":"";
  const label=relative?relative+"到期":(days<0?"逾期 ":"还剩 ")+Math.abs(days)+" 天";
  return <span className={"due-badge "+className} data-when={tone} data-compact={compact}
    aria-label={label} title={dateLabel(date,today)+" · "+label}>
    {relative?<strong>{relative}{!compact&&"到期"}</strong>:<>
      <span className="due-prefix">{days<0?"逾期":compact?"剩":"还剩"}</span>
      <strong>{Math.abs(days)}</strong>天
    </>}
  </span>;
}
