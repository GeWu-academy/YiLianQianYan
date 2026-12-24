import { useState } from "react";
import { recentDays, type Day } from "./day";

const terseDate = (date: string) => Number(date.slice(5, 7)) + "/" + Number(date.slice(8));

export default function WeekChart({ view }: { view: Day }) {
  const [selected, select] = useState(view.date);
  const [mode, setMode] = useState<"done" | "minutes">("done");
  const days = recentDays(view);
  const peak = Math.max(1, ...days.map(day => day.summary?.[mode] ?? 0));
  const current = days.find(day => day.date === selected)?.summary;
  const unit = mode === "done" ? "项" : "分钟";
  return (
    <section className="td-chart" aria-label="近七天记录">
      <div className="td-head">
        <h3>近七天</h3>
        <div role="group" aria-label="图表指标">
          <button type="button" aria-pressed={mode === "done"} onClick={() => setMode("done")}>完成数</button>
          <button type="button" aria-pressed={mode === "minutes"} onClick={() => setMode("minutes")}>计时</button>
        </div>
      </div>
      <div className="td-chart-bars">
        {days.map(({ date, summary }) => {
          const value = summary?.[mode];
          return (
            <button key={date} type="button" aria-pressed={date === selected} onClick={() => select(date)}
              aria-label={date + (value == null ? " 无记录" : " " + value + unit)}>
              <span>{value ?? "–"}</span>
              <span className="td-bar-body" aria-hidden="true">
                <i style={{ height: (value ?? 0) / peak * 100 + "%" }}/>
              </span>
              <span>{date === view.date ? "今天" : terseDate(date)}</span>
            </button>
          );
        })}
      </div>
      <p role="status">{terseDate(selected)} · {current
        ? "完成 " + current.done + " 项，未完成 " + current.pending + " 项，已计时 " + current.minutes + " 分钟"
        : "没有这天的记录"}</p>
      <details>
        <summary>查看所有记录</summary>
        {view.history.map(item => (
          <p key={item.date}>{item.date}　完成 {item.done} 项 · 未完成 {item.pending} 项 · 已计时 {item.minutes} 分钟</p>
        ))}
      </details>
    </section>
  );
}
