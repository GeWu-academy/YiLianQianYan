// Executed inside a sandboxed lesson. Only user-adjusted numeric controls
// participate. Text fields, form contents and document text stay in the frame.
const request = "yilian:lesson-values";
export const demoValueScript = `<script>(()=>{
  const touched=new Map();
  function sample(event) {
    const el=event.target;
    if(!event.isTrusted||!(el instanceof Element)||!el.matches('input[type=range],input[type=number],select:not([multiple]),button[value],button[data-value]'))return;
    const label=el.labels?.[0]||el.closest('label');
    const caption=label&&Array.from(label.childNodes).find(node=>
      (node.nodeType===3||node.nodeName==='SPAN'||node.nodeName==='STRONG')&&node.textContent.trim()
    );
    const title=el.getAttribute('aria-label')||caption?.textContent?.trim()||el.name||el.id;
    if(/otp|pin|password|secret|token|code|phone|card|account|口令|密码|验证码|手机号|身份证|账号|银行卡|密钥/i.test([title,el.id,el.name,el.autocomplete].join(' ')))return;
    const raw=el.getAttribute('data-value')??el.value;
    if(!/^-?\\d+(?:\\.\\d+)?$/.test(raw))return;
    const name=title||'数值'+(Array.from(document.querySelectorAll('input[type=range],input[type=number],select,button[value],button[data-value]')).indexOf(el)+1);
    touched.set(name,el);
  }
  window.addEventListener('input',sample,true);
  window.addEventListener('click',e=>{if(e.target instanceof HTMLButtonElement)sample(e)},true);
  window.addEventListener('message',e=>{
    if(e.source!==parent||e.data!=='${request}'||!e.ports[0])return;
    e.stopImmediatePropagation();
    const values=[];
    for(const [name,el] of touched){
      if(!el.isConnected||!el.matches('input[type=range],input[type=number],select:not([multiple]),button[value],button[data-value]'))continue;
      const raw=el.getAttribute('data-value')??el.value;
      if(/^-?\\d+(?:\\.\\d+)?$/.test(raw))values.push([name,Number(raw)]);
    }
    e.ports[0].postMessage(values.slice(-12));
    e.ports[0].close();
  },true);
})();</script>`;

// Treat the frame response as data. A page can contribute values only to the
// editable follow-up draft; it cannot supply a resource ID or trigger a send.
export function demoValues(items:unknown) {
  if(!Array.isArray(items))return "";
  const values:string[]=[];
  for(const pair of items.slice(0,12)){
    if(!Array.isArray(pair))continue;
    const [raw,value]=pair;
    if(typeof raw!=="string"||typeof value!=="number"||!Number.isFinite(value)||Math.abs(value)>=1e9)continue;
    const name=raw.trim().replace(/[：:]$/,"").trimEnd().replace(/ *= */g," 等于 ");
    if(!/^[\p{L}\d ._·%°（）()²³，,：:、\/＋+×÷−℃-]{1,56}$/u.test(name)
      || /otp|pin|password|secret|token|code|phone|card|account|口令|密码|验证码|手机号|身份证|账号|银行卡|密钥/i.test(name))continue;
    values.push(name+"="+value);
  }
  return values.join("；");
}

export function readDemoValues(frame:HTMLIFrameElement):Promise<string> {
  const page=frame.contentWindow;
  if(!page)return Promise.resolve("");
  // Transfer the return channel directly to this frame. No global listener
  // accepts messages from other pages, including sibling sandboxed origins.
  return new Promise(resolve=>{
    const {port1,port2}=new MessageChannel();
    const finish=(value:string)=>{
      clearTimeout(timer);
      port1.close();
      resolve(value);
    };
    const timer=setTimeout(()=>finish(""),350);
    port1.onmessage=event=>finish(demoValues(event.data));
    page.postMessage(request,"*",[port2]);
  });
}
