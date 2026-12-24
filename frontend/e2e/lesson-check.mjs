// node frontend/e2e/lesson-check.mjs <lesson.html> <output-directory> [name]
// No provider, application session, persistent browser profile or network is required.
import { chromium } from "playwright-core";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Same srcdoc preamble, sandbox and referrer policy as InteractivePreview.OfflinePage.
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'";
const preamble = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html{color-scheme:light}body{overflow-wrap:anywhere}img,video,canvas{max-width:100%}</style>`;
const selectors = 'button,input:not([type="hidden"],[type="file"],[type="password"]),select,textarea,summary,[role="slider"],[role="button"],[role="tab"],[role="radio"],[role="switch"],[onclick]';
const compact = value => String(value).replace(/\s+/g, " ").trim().slice(0, 180);

// Read rendered output independently of the active control. A moved thumb, selected
// option, hover style or focus ring by itself is not proof that the lesson responded.
function snapshot() {
  if (document.URL !== "about:srcdoc") throw Error("Navigation is not a lesson update");
  const visible = el => el.getClientRects().length && !el.closest("details:not([open])") &&
    getComputedStyle(el).visibility === "visible";
  const hash = source => {
    let n = 2166136261;
    for (let i = 0; i < source.length; i++) n = Math.imul(n ^ source.charCodeAt(i), 16777619);
    return (n >>> 0).toString(16);
  };
  const lines = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    const value = walker.currentNode.textContent.trim();
    if (value && !el.closest("button,input,select,textarea,script,style,svg,noscript,summary,[role=tab],[role=button]") && visible(el)) {
      lines.push(value);
    }
  }
  const graphics = selector => [...document.querySelectorAll(selector)].filter(el => visible(el) && !el.closest("button,[role=button]"));
  const svg = graphics("svg").map(el => hash(el.outerHTML));
  const canvas = graphics("canvas").map(el => {
    try { return hash(el.toDataURL()); } catch { return "unreadable"; }
  });
  const graph = graphics("meter,progress,[role=meter],[role=progressbar],[style]").filter(el=>
    !el.closest("input,textarea,select,[role=slider],[role=tab]")).map(el => [
    el.value, el.getAttribute("aria-valuenow"), el.getAttribute("style")
  ]);
  return { lines, text: hash(lines.join("\n")), svg: svg.join(","), canvas: canvas.join(","), graph: hash(JSON.stringify(graph)) };
}

async function discover(frame) {
  const handles = await frame.locator(selectors).elementHandles();
  const controls = await frame.locator(selectors).evaluateAll(nodes => nodes.map((el, index) => {
    const label = el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText ||
      el.getAttribute("title") || el.placeholder || el.name || el.id || el.type;
    const type = el.getAttribute("role") || (el.matches("input") ? el.type : el.localName);
    const enabled = !el.matches(":disabled,[aria-disabled=true]") && !el.readOnly;
    const visible = !!el.getClientRects().length && getComputedStyle(el).visibility === "visible";
    return { index, type, label: label?.replace(/\s+/g, " ").trim().slice(0, 48), enabled: enabled && visible };
  }));
  return { controls, handles };
}

async function operate(handle, type) {
  if (type === "range" || type === "slider") {
    const key = await handle.evaluate(el => {
      const value = Number(el.value ?? el.getAttribute("aria-valuenow"));
      const max = Number(el.max || el.getAttribute("aria-valuemax") || 100);
      return value >= max / 2 ? "Home" : "End";
    });
    await handle.press(key);
    return key;
  }
  if (type === "select") {
    const index = await handle.evaluate(el => [...el.options].findIndex(o => !o.disabled && !o.selected && o.value !== ""));
    if (index < 0) throw Error("No alternative option");
    await handle.selectOption({index});
    return "select";
  }
  if (type === "number") {
    await handle.press("ArrowUp");
    return "ArrowUp";
  }
  if (["text","textarea","search"].includes(type)) {
    await handle.fill("12");
    await handle.press("Tab");
    return "fill";
  }
  await handle.click({timeout: 900});
  return "click";
}

async function probeControl(frame, handle, control) {
  await handle.scrollIntoViewIfNeeded({timeout: 900});
  const read = () => frame.evaluate(snapshot);
  const pre = await read();
  await frame.page().waitForTimeout(100);
  const before = await read();
  const action = await operate(handle, control.type);
  await frame.page().waitForTimeout(170);
  let after = await read();
  const channels = ["text","svg","canvas","graph"];
  let last;
  for (let i = 0; i < 3; i++) {
    await frame.page().waitForTimeout(120);
    last = after;
    after = await read();
    if (channels.every(key => last[key] === after[key])) break;
  }
  const changed = channels.filter(key => pre[key] === before[key] && last[key] === after[key] && before[key] !== after[key]);
  const index = before.lines.findIndex((line, i) => line !== after.lines[i]);
  const start = index < 0 ? before.lines.length : index;
  const evidence = Object.fromEntries(changed.map(key => [key, key === "text" ?
    [before,after].map(s => compact(s.lines.slice(start,start+2).join(" "))) : [before[key],after[key]].map(compact)]));
  return {index:control.index, action, changed, evidence};
}

export async function inspectLesson(html, {output, name="lesson", viewport={width:960,height:680}} = {}) {
  const executablePath = [process.env.YILIAN_UI_BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(path => path && existsSync(path));
  const errors = [], blocked = [], screenshots = [];
  name = basename(name);
  if (output) await mkdir(output, {recursive:true});
  const browser = await chromium.launch({executablePath, headless:true, args:["--mute-audio","--disable-background-networking"]});
  const report = {name, ok:false, summary:"", controls:[], attempts:[], changedCount:0, errors, blocked, screenshots};
  const add = (list,value) => {
    const text = compact(value);
    if (list.length < 12 && !list.includes(text)) list.push(text);
  };
  try {
    // An opaque iframe has no service worker access. Playwright's service
    // worker override would itself throw a SecurityError in that frame.
    const context = await browser.newContext({viewport, offline:true, acceptDownloads:false, reducedMotion:"reduce"});
    await context.route("**/*", route => {
      add(blocked, route.request().resourceType()+" request");
      return route.abort("blockedbyclient");
    });
    await context.routeWebSocket("**/*", socket => {add(blocked,"WebSocket");return socket.close();});
    await context.addInitScript(() => {
      if (window === window.top) return;
      window.navigation?.addEventListener("navigate", event => {
        event.preventDefault();
        console.warn("lesson blocked navigation");
      });
      document.addEventListener("securitypolicyviolation", event => console.warn("lesson blocked "+event.effectiveDirective));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(2000);
    // Edge requires a committed parent origin for an opaque sandboxed child.
    // Fulfil that single navigation locally, keeping all other traffic blocked.
    const host = "https://lesson.invalid/";
    await page.route(host, route=>route.fulfill({contentType:"text/html",body:
      '<!doctype html><style>html,body,iframe{border:0;margin:0;display:block;width:100%;height:100%}</style><body></body>'}),{times:1});
    await page.goto(host);
    page.on("pageerror", error => add(errors, error.message));
    page.on("console", msg => {
      const text=msg.text();
      if (text.startsWith("lesson blocked ") || /content security policy|blocked .*sandbox|unsafe attempt to initiate navigation/i.test(text)) add(blocked,text.replace(/https?:\/\/[^\s'"]+/gi,"[external URL]"));
      else if (msg.type()==="error") add(errors,text);
    });
    page.on("dialog", dialog => {add(blocked,"dialog");void dialog.dismiss();});
    page.on("framenavigated", frame => {
      if (frame.url() && !["about:srcdoc","about:blank"].includes(frame.url())) add(blocked,"frame navigation");
    });
    const shot = async label => {
      if (!output) return;
      const path = join(output,name+"-"+label+".png");
      await page.screenshot({path, animations:"disabled",timeout:5000});
      screenshots.push(path);
    };
    const load = async size => {
      await page.setViewportSize(size);
      await page.evaluate(content => new Promise(resolve => {
        const frame = document.createElement("iframe");
        frame.sandbox="allow-scripts";
        frame.referrerPolicy="no-referrer";
        frame.onload=()=>resolve();
        frame.srcdoc=content;
        document.body.replaceChildren(frame);
      }),preamble+html);
      const frame = await (await page.locator("iframe").elementHandle()).contentFrame();
      const location = await frame.evaluate(()=>document.URL);
      if (location !== "about:srcdoc") throw Error("Lesson navigated away");
      // Frame load may precede Edge's first paint of a cross-origin iframe.
      await frame.evaluate(async()=>{
        await document.fonts.ready;
        await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
      });
      await frame.waitForTimeout(350);
      return frame;
    };
    const layout = async frame => {
      const initial=await frame.evaluate(()=>{
        const root=document.scrollingElement;
        return {width:root.clientWidth,height:root.clientHeight,scrollWidth:root.scrollWidth,
          scrollHeight:root.scrollHeight,overflowX:root.scrollWidth-root.clientWidth>2};
      });
      if (initial.scrollHeight > initial.height+2) {
        await page.mouse.move(8,initial.height/2);
        await page.mouse.wheel(0, Math.min(450, initial.height));
        await page.waitForTimeout(160);
        initial.scrolled=await frame.evaluate(()=>document.scrollingElement.scrollTop>0);
        await frame.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
      }
      return initial;
    };
    const frame = await load(viewport);
    report.summary = compact(await frame.locator("body").innerText());
    await shot("initial");
    report.layout=await layout(frame);
    const {controls,handles}=await discover(frame);
    report.controls=controls.slice(0,40);
    const active=controls.filter(c=>c.enabled).sort((a,b)=>{
      const score=type=>["range","slider","select","number","checkbox","radio"].includes(type)?0:type==="summary"?2:1;
      return score(a.type)-score(b.type);
    });
    for (const control of active.slice(0,10)) {
      let result;
      const issueCount=errors.length+blocked.length;
      try {
        result=await probeControl(frame,handles[control.index],control);
      } catch(error) {
        result={index:control.index,changed:[],error:compact(error.message)};
      }
      report.attempts.push(result);
      if (result.changed.length && issueCount===errors.length+blocked.length && ++report.changedCount===1) await shot("changed");
      if (blocked.includes("frame navigation")) break;
    }
    const narrow=await load({width:390,height:720});
    await shot("narrow");
    report.narrow=await layout(narrow);
    report.ok=report.changedCount>0 && !errors.length && !blocked.length &&
      [report.layout,report.narrow].every(s=>!s.overflowX && s.scrolled!==false);
    return report;
  } catch(error) {
    add(errors,error.message);
    return report;
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [file,output,name]=process.argv.slice(2);
  if (!file||!output) throw Error("Usage: node lesson-check.mjs input.html output-dir [name]");
  const report=await inspectLesson(await readFile(file,"utf8"),{output,name:name||basename(file,extname(file))});
  const json=JSON.stringify(report,null,2);
  await writeFile(join(output,report.name+".json"),json+"\n");
  console.log(json);
  if(!report.ok) process.exitCode=1;
}
