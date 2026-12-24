import type { ConversationInput, UserInputAnswer } from "../../api/chat";
import { getCloudProfile } from "../../api/cloud";

const prefix="ylqy.awaiting-answer:";
type KeyStore=Pick<Storage,"getItem"|"setItem"|"removeItem">;

export function answerSession(storage:KeyStore, profile:string, generation:string) {
  const key=(q:ConversationInput)=>prefix+JSON.stringify([profile,generation,q.conversation_id]);
  const identity=(q:ConversationInput)=>JSON.stringify([q.run_id,q.question_id,q.tool_call_id,q.revision]);
  return {
    read(q:ConversationInput):UserInputAnswer|undefined {
      try {
        const raw=storage.getItem(key(q));
        if(!raw)return;
        const {source,text,option_id}=JSON.parse(raw);
        if(source!==identity(q))return;
        const draft:UserInputAnswer={revision:q.revision};
        if(typeof text==="string" && (q.kind==="text"||q.allow_text))draft.text=text;
        if(q.kind==="single_choice" && q.options.some(o=>o.id===option_id))draft.option_id=option_id;
        if(draft.option_id||draft.text)return draft;
      } catch { /* The in-memory answer remains available when session storage is unavailable. */ }
    },
    save(q:ConversationInput,draft:UserInputAnswer|undefined){
      try {
        if(!draft?.text&&!draft?.option_id)storage.removeItem(key(q));
        else storage.setItem(key(q),JSON.stringify({source:identity(q),text:draft.text,option_id:draft.option_id}));
      } catch { /* Do not interrupt editing if this window cannot persist the draft. */ }
    }
  };
}

export type AnswerSession=ReturnType<typeof answerSession>;
let current:Promise<AnswerSession|undefined>|undefined;

export function currentAnswerSession(){
  return current??=getCloudProfile().then(result=>{
    if(result.ok&&result.data.active_profile_id&&result.data.active_generation)
      return answerSession(window.sessionStorage,result.data.active_profile_id,result.data.active_generation);
  }).catch(()=>undefined);
}

if(typeof window!=="undefined"){
  window.addEventListener("yilian:profile-transition",()=>{
    current=undefined;
    try {
      for(const key of Object.keys(window.sessionStorage))if(key.startsWith(prefix))window.sessionStorage.removeItem(key);
    } catch { /* Session storage may be disabled. */ }
  });
}
