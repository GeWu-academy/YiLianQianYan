import { useMemo, useState } from "react";
import type { MemoryActivity } from "../../api/memory";
import MemorySpaceView, { type SpaceEdge, type SpaceMemory } from "./MemorySpaceView";

const lanes = {
  chat_message: { name: "用户", row: 0 },
  assistant_message: { name: "助手", row: 1 },
  automation_message: { name: "自动委托", row: 2 },
} as const;
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
});
const columnWidth = 150;
const rowHeight = 86;

export function activityGeometry(entries: MemoryActivity[]) {
  const messages = entries.filter(entry => entry.kind in lanes)
    .sort((a, b) => a.recorded_at - b.recorded_at || a.id.localeCompare(b.id));
  const previous = new Map<string, string>();
  const edges: SpaceEdge[] = [];
  const items: SpaceMemory[] = messages.map((entry, index) => {
    const lane = lanes[entry.kind as keyof typeof lanes];
    const times = entry.revision_times?.length ? entry.revision_times : [entry.recorded_at];
    const versions = times.map((time, i) => ({
      version_id: `${entry.id}/${i + 1}`, revision: i + 1, layer: i, baseline: false,
      content: "", source: entry.kind, status: "active", recorded_at: time, reason: "",
    }));
    if (entry.conversation_id) {
      const from = previous.get(entry.conversation_id);
      if (from) edges.push({ id: `${from}>${entry.id}`, source: from, target: entry.id, label: "同一对话的下一条消息" });
      previous.set(entry.conversation_id, entry.id);
    }
    const text = entry.content?.trim() || lane.name;
    const label = [...text.split(/\s+·\s+|\n/u)[0]].slice(0, 16).join("");
    return {
      id: entry.id, x: index * columnWidth, y: lane.row * rowHeight,
      label, caption: lane.name, versions, currentVersionId: versions[versions.length - 1].version_id,
    };
  });
  return { messages, items, edges };
}

export default function ActivityMap({ entries, mode, onOpen }: {
  entries: MemoryActivity[];
  mode: "2d" | "3d";
  onOpen: (entry: MemoryActivity, revision: number) => void;
}) {
  const { messages, items, edges } = useMemo(() => activityGeometry(entries), [entries]);
  const [focused, setFocused] = useState<string | null>(null);
  const byId = new Map(items.map(item => [item.id, item]));
  function open(id: string, revision: number) {
    const entry = messages.find(message => message.id === id);
    if (entry) onOpen(entry, revision);
  }
  if (!items.length) return <p>当前已加载记录中没有对话消息。</p>;
  const width = Math.max(500, items.length * columnWidth + 85);
  return <section aria-label="底层消息轨迹" className="activity-map">
    <p>从左到右按消息时间排序，纵向区分用户、助手和自动委托。连线表示同一对话，立体高度表示修订次数。</p>
    {mode === "3d" ? <div className="memory-chronicle activity-map-stage">
      <MemorySpaceView items={items} edges={edges} focusedId={focused} onFocus={setFocused}
        onVersion={(id, version) => open(id, version.revision)} />
    </div> : <div className="activity-map-flat" tabIndex={0} aria-label="按时间横向浏览消息">
      <svg width={width} height="270" role="group" aria-label="二维消息轨迹">
        {Object.values(lanes).map(lane => <g key={lane.name}>
          <text x={8} y={34 + lane.row * rowHeight}>{lane.name}</text>
          <line x1={65} y1={30 + lane.row * rowHeight} x2={width} y2={30 + lane.row * rowHeight} />
        </g>)}
        {edges.map(edge => {
          const a = byId.get(edge.source)!, b = byId.get(edge.target)!;
          return <path key={edge.id} d={`M${130 + a.x} ${30 + a.y} L${130 + b.x} ${30 + b.y}`} />;
        })}
        {items.map((item, i) => {
          const x = 130 + item.x, y = 30 + item.y;
          const revision = item.versions.length;
          const stamp = timeFormat.format(messages[i].recorded_at);
          const choose = () => open(item.id, revision);
          return <g key={item.id} role="button" tabIndex={0} aria-label={`${item.caption}，${item.label}，${revision}版`}
            onClick={choose} onKeyDown={event => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); choose(); }
            }}>
            <circle cx={x} cy={y} r={8} />
            <text x={x} y={y + 24} textAnchor="middle">{[...item.label].length > 9 ? [...item.label].slice(0, 9).join("") + "…" : item.label}</text>
            <text className="activity-map-caption" x={x} y={y + 42} textAnchor="middle">{stamp} · V{revision}</text>
            <title>{messages[i].content} · {stamp}</title>
          </g>;
        })}
      </svg>
    </div>}
  </section>;
}
