import type {Activity} from "../../api/proactive";

export interface FeedGroup extends Activity {
  ids: string[];
  times: number[];
  own: boolean;
}
const tidy=(s:string)=>s.trim().replace(/\s+/g," ");

/** Group repeated evidence for one goal. Manual posts and distinct actions remain independent. */
export function groupActivity(events:Activity[], softwareGoals=new Set<string>()):FeedGroup[]{
  const groups=new Map<string,FeedGroup>();
  const seen=new Set<string>();
  for(const event of [...events].sort((a,b)=>b.at-a.at)){
    if(seen.has(event.id))continue;
    seen.add(event.id);
    const isNotice=softwareGoals.has(event.goal_id)&&["created","updated"].includes(event.kind);
    const key=isNotice?JSON.stringify(["software",event.goal_id,tidy(event.title)]):event.goal_id && event.kind==="updated"
      ? JSON.stringify([event.goal_id,event.kind,tidy(event.title),tidy(event.summary)])
      : event.id;
    let group=groups.get(key);
    if(!group){
      group={...event,id:key,own:false,ids:[],times:[]};
      groups.set(key,group);
    }
    group.ids.push(event.id);
    group.times.push(event.at);
  }
  return [...groups.values()];
}

export function references(row:FeedGroup){
  return [...new Set([row.id,...row.ids])];
}
