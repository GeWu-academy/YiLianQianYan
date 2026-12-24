import {it,expect} from "vitest";
import {replyDeliverables} from "./replyDeliverables";

const word={kind:"word_document",resource_id:"w",name:"文档.docx",size:4500,mime_type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
const tool={name:"create_document",toolCallId:"make",args:{},status:"success" as const,result:JSON.stringify(word)};
const message={id:"a",role:"assistant",content:"",created_at:1};

it("joins Word and interactive page receipts with attachments and only presents each ID once",()=>{
  const page={kind:"interactive_page",resource_id:"site",name:"展示.html",size:308,mime_type:"text/html"};
  const tools=[{...tool,result:'{"kind":',execution:tool}, {...tool,result:JSON.stringify(page)}];
  expect(replyDeliverables({...message,process:{tools}}).map(f=>f.name)).toEqual([word.name,page.name]);
  expect(replyDeliverables({...message,process:{tools},attachments:[{id:"w",name:"原始文件.docx"}]}).map(f=>f.name))
    .toEqual(["原始文件.docx",page.name]);
});

it("never converts planned, failed or unapproved documents into previews",()=>{
  const tools=[{...tool,execution:{...tool,status:"error" as const}}, {...tool,execution:{...tool,approvalStatus:"rejected" as const}},
    {...tool,execution:{...tool,verificationStatus:"failed" as const}}, {...tool,result:undefined,args:word}, {...tool,name:"read_file"}];
  expect(replyDeliverables({...message,content:tool.result,process:{tools}})).toEqual([]);
});
