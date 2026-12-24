export interface SystemData {
  process_count?: number;
  hostname: string;
  os: string;
  kernel: string;
  uptime_secs: number;
  cpu: { name: string; cores: number; usage_pct: string; per_core: string[] };
  memory: {
    total_gb: string;
    used_gb: string;
    usage_pct: string;
    swap_total_gb: string;
    swap_used_gb: string;
  };
  disks: {
    mount: string;
    name: string;
    total_gb: string;
    used_gb: string;
    available_gb: string;
    usage_pct: string;
  }[];
  gpu: { name: string; vram_gb: string; driver: string; resolution: string }[];
}

export function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days > 0 ? `${days}天 ` : ""}${hours}时${minutes}分`;
}


export interface Sample {
  at: number;
  cpu_pct: number | null;
  memory_pct: number | null;
  used_gb: string;
  available_gb: string;
  total_gb: string;
  per_core: number[];
}

export interface Pulse {
  sample: Sample;
  active_tasks: number;
  memory_pressure: boolean;
}
export const intervalMs = 2000;
export const windows = [1, 5, 15] as const;
export const clock = (at:number) => new Date(at).toLocaleTimeString("zh-CN",{hour12:false});
export const pct = (value:number|null|undefined) => value == null || !Number.isFinite(value) ? "—" : value.toFixed(1) + "%";
export function appendSample(rows: Sample[], point: Sample): Sample[] {
  const last = rows[rows.length - 1];
  if (last?.at === point.at) return rows;
  if (last && point.at < last.at) return [point];
  return [...rows.filter(row => point.at - row.at <= 15 * 60_000), point].slice(-512);
}
export function chartWindow(rows: Sample[], minutes:number) {
  const end = rows[rows.length-1]?.at ?? 0;
  const visible=rows.filter(row=>end-row.at <= minutes*60000);
  const start=visible.length>1 ? visible[0].at : end-intervalMs;
  return {start,end,visible};
}
export type Metric = "cpu_pct" | "memory_pct";
export function splitSeries(rows:Sample[], key:Metric) {
  const segments:Sample[][] = [];
  let previous:Sample | undefined;
  for (const item of rows) {
    if (item[key] === null) { previous=undefined;continue; }
    if (!previous || item.at - previous.at > intervalMs * 1.8) segments.push([]);
    segments[segments.length-1].push(item);
    previous=item;
  }
  return segments;
}
export function storageSummary(disks:SystemData["disks"]) {
  const known = disks.filter(d=>Number(d.total_gb)>0 && Number.isFinite(Number(d.used_gb)));
  if(!known.length) return null;
  const used = known.reduce((total,d)=>total+Number(d.used_gb),0);
  const capacity = known.reduce((total,d)=>total+Number(d.total_gb),0);
  return {used,capacity,percent:Math.min(100,used*100/capacity)};
}
export function capacity(value:number) {
  return value>=1024 ? (value/1024).toFixed(2)+" TiB" : value.toFixed(1)+" GiB";
}
