import type {ProductEvent} from "../../api/events";
export interface InboxItem{id:string;title:string;at:number;path:string;read:boolean}
export const inboxEvent="yilian:inbox";
const key="yilian.inbox.v1";
export function inbox():InboxItem[]{
 try{return JSON.parse(localStorage.getItem(key)??"[]")}catch{return []}
}
export function saveInbox(items:InboxItem[]){
 try{localStorage.setItem(key,JSON.stringify(items.slice(0,60)))}catch{return}
 window.dispatchEvent(new Event(inboxEvent));
}
export function incoming(e:ProductEvent):InboxItem|undefined{
 if(!e.id)return;
 if(e.type==="proactive.message")return {id:e.id,title:"小涟有新的跟进",at:Date.now(),path:"/proactive",read:false};
 if(e.type!=="software.monitor.alert")return;
 const {alert,registration_id:id}=e.payload;
 if(!alert||typeof alert!=="object"||typeof id!=="string")return;
 const value=alert as {kind:string;id?:string;observed_at?:number};
 const title=({wechat_messages_received:"微信会话有新消息",notification_received:"已连接软件收到系统通知",unread_increased:"已连接软件未读数增加"} as Record<string,string>)[value.kind];
 if(typeof title!=="string")return;
 return {id:value.id||e.id,title,at:value.observed_at||Date.now(),path:"/desktop/apps/"+encodeURIComponent(id),read:false};
}
export function addIncoming(event:ProductEvent){
 const item=incoming(event);
 if(!item)return;
 const previous=inbox();
 if(!previous.some(p=>p.id===item.id))saveInbox([item,...previous]);
}
