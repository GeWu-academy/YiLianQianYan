// Independent checks for the fixed synthetic cases in note-scale.mjs.
// A working transport and the right evidence do not imply a correct answer.
// Usage: node frontend/e2e/note-scale-review.mjs <live/scale.json>
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const data=JSON.parse(await readFile(process.argv[2],"utf8"));
assert(data.paid && !data.before,"pass the live fixture report");
const checks=[];
function check(mode,kind,criterion,test) {
  checks.push({mode,kind,criterion,ok:Boolean(test)});
}
for(const mode of ["auto","work"]){
  const [n,groups,size,seats,price,book,qty,discount]=mode==="auto"?
    [320,37,16,48,385,18,27,36]:[400,46,13,41,428,23,31,29];
  const people=groups*size,cars=Math.ceil(people/seats),total=cars*price;
  const byKind=kind=>data.rows.find(r=>r.mode===mode&&r.kind===kind);
  const answer=kind=>{
    const row=byKind(kind);
    assert(row?.displayed&&row.answer&&row.requests.at(-1).model.startsWith("deepseek"),mode+" "+kind);
    return row.answer.replaceAll("**","").replaceAll(",","").replace(/\s+/g,"");
  };
  for(const kind of ["all","focus"]){
    const text=answer(kind);
    check(mode,kind,"人数、最少车辆和费用",text.includes(people+"人")&&text.includes(cars+"辆")&&text.includes(total+"元"));
    const totals=[...text.matchAll(/(?:总价|总车费|总费用|包车费|合计)[：:为]*(\d+)元/g)].map(m=>Number(m[1]));
    check(mode,kind,"标注的总价与独立算式一致",totals.every(t=>t===total));
  }
  const single=answer("ordinal");
  check(mode,"ordinal","本条主要事实",single.includes(groups+"组")&&single.includes(size+"人")&&single.includes("苍鹭专线"));
  check(mode,"ordinal","短问不重报车费或无关模板",single.length<=100&&!/培训|流程|资料归档|总价|车费/.test(single));
  const count=byKind("count");
  check(mode,"count","只查有效总数，无模型请求",count.answer===String(n)&&!count.requests.length&&!count.classifiers);
  const missing=answer("missing");
  check(mode,"missing","人数已知，车数与总价未定",missing.includes(people+"人")&&/无法确定|不能确定|不确定/.test(missing)&&!/能确定人数和总价/.test(missing));
  check(mode,"missing","未主动新增一车一组等假设",!/若1辆对应1组|若一辆对应一组/.test(missing));
  for(const kind of ["cold","repeat","edited"]){
    const text=answer(kind),amount=(book+Number(kind==="edited"))*qty-discount;
    check(mode,kind,"整单金额正确且未自行引入额外条件",text.includes(amount+"元")&&!/不能确定|无法确定|取决于|若已含|没有明确说明/.test(text));
  }
  check(mode,"repeat","没有重新提炼任何长批次",byKind("repeat").requests.length===1);
  check(mode,"edited","只重算一组并重新回答",byKind("edited").requests.filter(q=>q.type==="extract").length===1);
}
console.log(JSON.stringify({criteria:checks.length,passed:checks.filter(x=>x.ok).length,issues:checks.filter(x=>!x.ok)},null,2));
process.exitCode=checks.some(x=>!x.ok)?1:0;
