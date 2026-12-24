import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import ConversationMarkdown from "./ConversationMarkdown";
import TexFormula from "./TexFormula";
import { mathMarkdown } from "./mathMarkdown";

const sample=String.raw`矩阵运算讲义
一、基本概念
矩阵：由 $m$ 行 $n$ 列排列成的数表，记作 \(A_{m\times n}\)。
二、加法与数乘
**矩阵加法**：对应元素相加。
$$(A+B)_{ij}=a_{ij}+b_{ij}$$
数乘：每个元素乘以 $k$。
$$(kA)_{ij}=k\cdot a_{ij}$$
三、矩阵乘法（核心）
设 A 为 $m\times n$，B 为 $n\times p$。
$$C_{ij}=\sum_{k=1}^{n}a_{ik}b_{kj}$$
**关键性质**：
- 不满足交换律
- 满足结合律`;
describe("technical answers",()=>{
  it("prevents Markdown emphasis from consuming TeX subscripts",()=>{
    const original=sample;
    const mounted=renderToStaticMarkup(createElement(MemoryRouter,{},createElement(ConversationMarkdown,{text:sample})));
    expect(mounted.match(/<h1>(.*?)<\/h1>/)?.[1].replace(/<[^>]+>/g,"")).toBe("矩阵运算讲义");
    expect(mounted.match(/<h2>/g)).toHaveLength(3);
    expect(mounted).not.toContain("<em>");
    expect(mounted).not.toContain("$$");
    expect(mounted).toContain("a_{ik}b_{kj}");
    expect(sample).toBe(original);
  });
  it("renders sums, subscripts and matrices without requesting any external content",()=>{
    const source=String.raw`\sum_{i=1}^n \begin{bmatrix} 1 & 2 \\ 3 & 4 \end{bmatrix} x_i`;
    const html=renderToStaticMarkup(createElement(TexFormula,{source,block:true}));
    expect(html).toContain("katex-display");
    expect(html).toContain("application/x-tex");
    expect(html).toContain("复制公式源码");
    expect(renderToStaticMarkup(createElement(TexFormula,{source:String.raw`\badcommand{a}`}))).toContain("lesson-tex-raw");
  });
  it("leaves currency, literal examples, links and fenced code untouched",()=>{
    const tick=String.fromCharCode(96);
    for(const text of ["预算 $5 到 $10","$3.20 and $4.80","[文档](https://example.org/$id$)",tick+"$x_y$"+tick,
      tick.repeat(3)+"tex\n$$x_1$$\n"+tick.repeat(3),"~~~md\n\\(x\\)\n~~~","价格 \\$30","$x","    $$unchanged$$"]){
      expect(mathMarkdown(text)).toEqual(text);
    }
    expect(mathMarkdown("内联 \\(x_i\\) 后")).toBe("内联 $$x_i$$ 后");
    expect(mathMarkdown("前文\\[x_1\\]后文")).toContain("\n$$\nx_1\n$$\n");
  });
});
