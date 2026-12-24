import {useEffect, useState} from "react";

export default function MinuteClock({ visible }: { visible: boolean }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!visible) return;
    let timer = 0;
    const tick = () => {
      const date = new Date();
      setNow(date);
      timer = window.setTimeout(tick, 60_000 - date.getSeconds() * 1000 - date.getMilliseconds());
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [visible]);
  return <time dateTime={now.toISOString()}>
    <span className="dw-clock-time">{now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })}</span>
    <small className="dw-clock-date">
      {now.toLocaleDateString("zh-CN", { month:"long", day:"numeric" })}
      <span>{now.toLocaleDateString("zh-CN", {weekday:"short"})}</span>
    </small>
  </time>;
}
