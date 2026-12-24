import { describe, expect, it } from "vitest";
import {searchOrder,searchProviderName,type SavedSearchProvider} from "./cloud";

const provider=(id:string,configured=true):SavedSearchProvider=>({
  provider:id,base_url:"https://example.invalid",configured,credential_state:configured?"local_only":"anonymous",provider_account_id:null,
});
describe("search provider settings",()=>{
  it("lists only configured alternatives, keeps the selected provider first, and allows opting out",()=>{
    const providers=[provider("brave"),provider("tavily"),provider("bocha",false),provider("deepseek")];
    const config={...providers[1],providers,auto_switch:true};
    expect(searchOrder(config)).toEqual(["tavily","brave","deepseek"]);
    expect(searchOrder({...config,auto_switch:false})).toEqual(["tavily"]);
    expect(searchOrder({...config,...provider("anysearch",false)}).map(searchProviderName))
      .toEqual(["AnySearch","Brave Search","Tavily","DeepSeek 搜索"]);
  });
});
