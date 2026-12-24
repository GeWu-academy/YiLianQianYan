import { describe,it,expect } from "vitest";
import { slashSearch,matchingSkills } from "./ComposerSkills";
describe("composer skill selection",()=>{
  it("preserves draft content and avoids paths and URLs",()=>{
    expect(slashSearch("已经写好的正文\n/审稿")).toEqual({prefix:"已经写好的正文\n",query:"审稿"});
    expect(slashSearch("https://example.org/demo")).toBeNull();
    expect(slashSearch("/home/data")).toBeNull();
    expect(slashSearch("C:/Projects")).toBeNull();
    expect(slashSearch("/")).toEqual({prefix:"",query:""});
  });
  it("matches the actual name before descriptions",()=>{
    const rows=["translation","writer-extra","writer"].map(name=>({name,path:name,editable:false,description:"writer"}));
    expect(matchingSkills(rows,"WRITER").map(row=>row.name)).toEqual(["writer","writer-extra","translation"]);
  });
});
