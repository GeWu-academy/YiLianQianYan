import {memo,useMemo,useState} from "react";
import {Check,Copy} from "lucide-react";
import katex from "katex";
import "katex/dist/katex.min.css";

export default memo(function TexFormula({source,block,streaming}:{source:string;block?:boolean;streaming?:boolean}) {
  const [copied,setCopied]=useState(false);
  const markup=useMemo(()=>{
    try{
      return katex.renderToString(source,{displayMode:block,throwOnError:true,trust:false,strict:"ignore",output:"htmlAndMathml"});
    }catch{return null;}
  },[source,block]);
  const content=markup
    ? <span dangerouslySetInnerHTML={{__html:markup}}/>
    : <span className="lesson-tex-raw" title={streaming?undefined:"公式未能排版，保留原文"}>{source}</span>;
  if(!block)return <span className="lesson-tex-inline">{content}</span>;
  return <div className="lesson-equation">
    <div className="lesson-tex-scroll" tabIndex={0} role="group" aria-label="公式">{content}</div>
    {!streaming&&<button type="button" aria-label={copied?"公式已复制":"复制公式源码"} title={copied?"已复制":"复制 LaTeX 公式"}
      onClick={async()=>{
        try{await navigator.clipboard.writeText(source);setCopied(true);window.setTimeout(()=>setCopied(false),1400);}
        catch{setCopied(false);}
      }}>{copied?<Check size={15}/>:<Copy size={15}/>}</button>}
  </div>;
});
