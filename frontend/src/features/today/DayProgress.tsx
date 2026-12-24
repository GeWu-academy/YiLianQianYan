import { Sun, Trophy } from "lucide-react";
import "./progress.css";

export default function DayProgress({ done, total }: { done: number; total: number }) {
  const label = total ? "今天完成 " + done + " 项，共 " + total + " 项" : "今天没有排定时段";
  return (
    <div className="day-progress" role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="40" r="35" pathLength="100" strokeDasharray={total ? undefined : "1.25 2.75"} />
        {total > 0 && <circle className="day-progress-value" cx="40" cy="40" r="35" pathLength="100"
          strokeDasharray="100" strokeDashoffset={100 - 100 * done / total} transform="rotate(-90 40 40)" />}
      </svg>
      {!total ? <Sun size={28} /> : done === total ? <Trophy size={25} /> :
        <span><b>{done}</b> / {total}</span>}
    </div>
  );
}
