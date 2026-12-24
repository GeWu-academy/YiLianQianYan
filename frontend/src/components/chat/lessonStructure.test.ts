import { describe, expect, it } from "vitest";
import { structureLesson } from "./lessonStructure";

describe("lesson structure", () => {
  it("gives a matrix handout section levels, definition paragraphs, and intact math", () => {
    const formula = String.raw`$$C_{ij} = \sum_{k=1}^{n} a_{ik} b_{kj}$$`;
    const source = ["矩阵运算讲义", "一、基本概念", "**矩阵**：由数字排列而成。", "同型矩阵：行数和列数分别相同。",
      "二、矩阵乘法（核心）", "设 A 为 m×n 矩阵。", formula, "关键性质：", "- **不满足交换律**：AB ≠ BA"].join("\n");
    const result = structureLesson(source);
    expect(result).toContain("# 矩阵运算讲义\n\n## 一、基本概念");
    expect(result).toContain("**矩阵**：由数字排列而成。\n\n**同型矩阵**：行数和列数分别相同。");
    expect(result).toContain("## 二、矩阵乘法（核心）\n\n设 A 为 m×n 矩阵。\n\n"+formula+"\n\n**关键性质**：");
    expect(result).toContain("- **不满足交换律**：AB ≠ BA");
    expect(structureLesson(result)).toEqual(result);
  });

  it("leaves chat, Markdown, math and code unmodified", () => {
    for (const source of [
      "今天要买的东西\n一、苹果\n二、梨",
      "明天安排\n一、复习数学\n二、休息",
      "一、先关掉窗口。\n二、重新打开。",
      "# 矩阵运算讲义\n\n## 一、概念\n\n矩阵：矩形数表。",
      "复习讲义\n1. 导数\n2. 积分",
      "一、售价：$12\n二、售价：$16",
      "~~~txt\n矩阵运算讲义\n一、定义\n矩阵：示例\n二、应用\n~~~",
      "> 矩阵运算讲义\n> 一、概念\n> 二、性质",
      "矩阵运算讲义\n一、基",
    ]) expect(structureLesson(source)).toBe(source);
  });

  it("preserves literal examples and tables embedded in a handout", () => {
    const blocks = ["~~~typescript", "三、定义", "变量：不修改示例", "~~~", "",
      "| 列一 | 列二 |", "| --- | --- |", "| 一、变化 | 二、定义 |", "",
      "> 二、引用", "> **引用**：保留。", "", "1. 第一步", "2. 第二步", "",
      "[链接](https://example.com/1)", "价格 $15 与 $20"].join("\r\n");
    const input = "课堂讲义\r\n一、示范\r\n下面是示例。\r\n"+blocks+"\r\n二、练习\r\n请观察。";
    const display = structureLesson(input);
    expect(display).toContain(blocks);
    expect(display).toContain("## 二、练习\r\n\r\n请观察。");
    expect(display.replace(/\r\n/g, "")).not.toContain("\n");
  });

  it("waits for line completion and preserves multiline display formulas", () => {
    const body = "物理讲义\n一、基本定义\n阻力：影响运动。\n";
    expect(structureLesson(body+"二、计",true)).toMatch(/\n二、计$/);
    const formula = ["$$", "F = m a", "$$"].join("\n");
    const result = structureLesson(body+formula+"\n注意惯性系。");
    expect(result).toContain("\n\n"+formula+"\n\n注意惯性系。");
  });
});
