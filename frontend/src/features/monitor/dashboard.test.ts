import {afterEach,describe,expect,it,vi} from "vitest";
import {appendSample,chartWindow,splitSeries,storageSummary,pct,type Sample} from "./performance";
import {usageSeries,distribution} from "./usageSeries";
import {recentDays,useMonitorStore} from "./monitorStore";
import {getLlmUsage} from "../../api/system";
import type {LlmUsageReport} from "../../types";

vi.mock("../../api/system",()=>({getLlmUsage:vi.fn()}));
const sample=(at:number,cpu_pct:number|null=20):Sample=>({
  at,cpu_pct,memory_pct:58,per_core:[20],used_gb:"5.8",total_gb:"10",available_gb:"4.2",
});
const report:LlmUsageReport={
  prompt_tokens:60,completion_tokens:40,total_tokens:100,known_usage_count:1,unknown_usage_count:0,
  pending_attempt_count:0,failed_attempt_count:0,timezone_offset_minutes:480,
  days:[{date:"2026-01-28",prompt_tokens:60,completion_tokens:40,total_tokens:100}],
  models:[40,10,20,5,25].map((total_tokens,i)=>({
    model_id:String(i),model:"模型"+i,provider:"本地测试",total_tokens,prompt_tokens:total_tokens,completion_tokens:0,
    known_usage_count:1,unknown_usage_count:0,failed_attempt_count:0,
  })),
};
afterEach(()=>{useMonitorStore.getState().reset();vi.resetAllMocks();});
describe("live dashboard",()=>{
  it("keeps a bounded time window without repeated samples or a backwards clock",()=>{
    const rows=Array.from({length:460},(_,i)=>sample(i*2000));
    const saved=appendSample(rows,sample(920000));
    expect(saved).toHaveLength(451);
    expect(appendSample(saved,sample(920000))).toBe(saved);
    expect(appendSample(saved,sample(1))).toEqual([sample(1)]);
    expect(chartWindow(saved,1).visible).toHaveLength(31);
    expect(chartWindow(saved,5).visible).toHaveLength(151);
  });
  it("breaks the line over missed samples, with zero distinct from missing",()=>{
    const samples=[sample(0),sample(2000,0),sample(4000,null),sample(6000),sample(14000)];
    expect(splitSeries(samples,"cpu_pct").map(segment=>segment.length)).toEqual([2,1,1]);
    expect(splitSeries(samples,"memory_pct").map(segment=>segment.length)).toEqual([4,1]);
    expect(pct(null)).toBe("—");
    expect(pct(0)).toBe("0.0%");
  });
  it("weights volume percentages by capacity",()=>{
    const drive=(total:number,used:number)=>({mount:"V",name:"",total_gb:String(total),used_gb:String(used),available_gb:String(total-used),usage_pct:String(used/total*100)});
    expect(storageSummary([drive(20,18),drive(80,12)])?.percent).toBe(30);
    expect(storageSummary([drive(0,0)])).toBeNull();
  });
  it("retains empty days as unreported and conserves totals in long periods",()=>{
    expect(recentDays(7,new Date(2026,0,2))).toEqual({from:"2025-12-27",to:"2026-01-02"});
    const series=usageSeries(report,"2026-01-27","2026-01-29");
    expect(series.map(day=>day.reported)).toEqual([false,true,false]);
    const year=usageSeries(report,"2026-01-01","2026-12-31");
    expect(year.length).toBeLessThanOrEqual(30);
    expect(year.reduce((sum,d)=>sum+d.total,0)).toBe(100);
    expect(distribution(report).map(d=>d.percent)).toEqual([40,25,20,15]);
  });
  it("keeps the last successful report only for the current query",async()=>{
    vi.mocked(getLlmUsage).mockResolvedValueOnce(report).mockResolvedValueOnce(null);
    const store=useMonitorStore.getState;
    await store().refresh();await store().refresh();
    expect(store().report).toEqual(report);
    expect(store().error).toBeTruthy();
    store().setFilter("modelId","b");
    expect(store().report).toBeNull();
    expect(store().refreshedAt).toBeNull();
  });
  it("never lets an older request overwrite a more recent model choice",async()=>{
    let resolve!:(result:LlmUsageReport)=>void;
    vi.mocked(getLlmUsage).mockReturnValueOnce(new Promise(r=>{resolve=r;})).mockResolvedValueOnce(report);
    const store=useMonitorStore.getState;
    const first=store().refresh();
    await store().refresh();
    expect(getLlmUsage).toHaveBeenCalledTimes(1);
    store().setFilter("modelId","a");await store().refresh();
    resolve({...report,total_tokens:999});await first;
    expect(store().report?.total_tokens).toBe(100);
    expect(store().busy).toBe(false);
  });
});
