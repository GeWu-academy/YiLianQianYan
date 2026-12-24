// Local copies are keyed by profile and page, never by an absolute file path.
export interface MusicTrack {
  id: string;
  owner: string;
  order: number;
  name: string;
  modified: number;
  bytes: Blob;
}
export interface MusicPreference {
  selected: string;
  seconds: number;
  volume: number;
  view: "bars" | "wave";
  loop: "sequence" | "all" | "one";
}

const database="yilian.desktop.music";
export const musicOwner=(scope:string,pageId:string)=>JSON.stringify([scope,pageId]);
const prefKey=(owner:string)=>database+"."+owner;

export function readMusicPreference(owner:string):MusicPreference{
  let value: Partial<MusicPreference> | null=null;
  try { value=JSON.parse(localStorage.getItem(prefKey(owner))??"null"); } catch { /* Settings may be unavailable in a temporary profile. */ }
  return {
    selected:typeof value?.selected==="string"?value.selected:"",
    seconds:Math.max(0,Number(value?.seconds)||0),
    volume:typeof value?.volume==="number"?Math.min(1,Math.max(0,value.volume)):.65,
    view:value?.view==="wave"?"wave":"bars",
    loop:value?.loop==="all"||value?.loop==="one"?value.loop:"sequence"
  };
}
export function rememberMusic(owner:string,value:MusicPreference){
  try{localStorage.setItem(prefKey(owner),JSON.stringify(value));}catch{ /* In-memory controls remain usable. */ }
}

function openLibrary(){
  return new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(database,1);
    request.onupgradeneeded=()=>{
      const store=request.result.createObjectStore("tracks",{keyPath:["owner","id"]});
      store.createIndex("owner","owner");
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}

async function transaction<T>(mode:IDBTransactionMode,perform:(store:IDBObjectStore)=>()=>T){
  const db=await openLibrary();
  try{
    return await new Promise<T>((resolve,reject)=>{
      const tx=db.transaction("tracks",mode);
      tx.onabort=()=>reject(tx.error);
      try{
        const result=perform(tx.objectStore("tracks"));
        tx.oncomplete=()=>resolve(result());
      }catch(error){tx.abort();reject(error);}
    });
  }finally{db.close();}
}

export function readMusicTracks(owner:string):Promise<MusicTrack[]>{
  return transaction("readonly",store=>{
    const results=store.index("owner").getAll(owner);
    return ()=>results.result.sort((a:MusicTrack,b:MusicTrack)=>a.order-b.order);
  });
}

export function addMusicTracks(tracks:MusicTrack[]){
  return transaction("readwrite",store=>{
    for(const track of tracks)store.add(track);
    return ()=>undefined;
  });
}

export function removeMusicTrack(track:MusicTrack){
  return transaction("readwrite",store=>{
    store.delete([track.owner,track.id]);
    return ()=>undefined;
  });
}

export async function clearMusicPage(scope:string,pageId:string){
  const owner=musicOwner(scope,pageId);
  await transaction("readwrite",store=>{
    const keys=store.index("owner").openKeyCursor(owner);
    keys.onsuccess=()=>{
      const cursor=keys.result;
      if(cursor){store.delete(cursor.primaryKey);cursor.continue();}
    };
    return ()=>undefined;
  });
  localStorage.removeItem(prefKey(owner));
}

export function prepareTracks(owner:string,prior:MusicTrack[],files:File[]){
  const seen=new Set(prior.map(t=>JSON.stringify([t.name,t.bytes.size,t.modified])));
  const added:MusicTrack[]=[];
  let duplicate=0,invalid=0;
  const order=prior.length?prior[prior.length-1].order+1:0;
  for(const file of files){
    if(!file.size || !(file.type.startsWith("audio/")||/\.(mp3|wav|aac|flac|m4a|oga|ogg|opus|webm)$/i.test(file.name))){invalid++;continue;}
    const ident=JSON.stringify([file.name,file.size,file.lastModified]);
    if(seen.has(ident)){duplicate++;continue;}
    seen.add(ident);
    added.push({owner,id:crypto.randomUUID(),name:file.name,modified:file.lastModified,order:order+added.length,
      bytes:new Blob([file],{type:file.type})});
  }
  return {added,duplicate,invalid};
}

export function displayTime(value:number) {
  const sec=Number.isFinite(value)?Math.max(0,Math.floor(value)):0;
  const minutes=Math.floor(sec/60);
  return (minutes>=60?Math.floor(minutes/60)+":":"")+String(minutes%60).padStart(2,"0")+":"+String(sec%60).padStart(2,"0");
}

export function nextTrack(index:number,length:number,mode:MusicPreference["loop"]):number|null{
  if(index<0||index>=length)return null;
  if(mode==="one")return index;
  if(index+1<length)return index+1;
  return mode==="all"?0:null;
}
