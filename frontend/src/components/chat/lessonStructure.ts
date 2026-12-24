// Display-only projection. Keep the original answer for copying and follow-ups.
const section = /^(?:第[一二三四五六七八九十百\d]+[章节讲]\s*|[一二三四五六七八九十百]{1,4}、\s*)[^。，、：:！？；;?!\x60|<>\[\]$]{2,34}$/u;
const title = /^[\p{L}\p{N} ·—()（）《》+×-]{2,38}$/u;
const teaching = /讲义|教程|知识点|笔记|复习提纲|概念|定义|定理|原理|性质|例题|推导|公式|运算|算法|应用场景|常见误区|基本方法|计算方法|解题步骤|模型|回归|分类|线性|数乘|乘法/;
const term = /^(\*\*[^*\n]{1,24}\*\*|[\p{Script=Han}][\p{L}\p{N} ·()（）-]{0,13})([：:])(.*)$/u;

// Only standalone blocks can be lifted out of a paragraph. Never parse
// chapter-like content inside literal examples or multi-line equations.
function classify(lines: string[]) {
  let fence = "", math = "";
  return lines.map(line => {
    const s = line.trim();
    if (fence) {
      if (s.startsWith(fence) && !s.split(fence[0]).join("")) fence = "";
      return "literal";
    }
    if (math) {
      if (s.endsWith(math)) { math = ""; return "formulaEnd"; }
      return "literal";
    }
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    if (marker) { fence = marker[1]; return "literal"; }
    if (!s) return "empty";
    if (/^(?:\s|>|[-+*]\s|\d+[.)]\s|<|\x60|\[)/.test(line)) return "literal";
    const close = s.startsWith("$$") ? "$$" : s.startsWith("\\[") ? "\\]" : "";
    if (close) {
      if (!s.slice(2).endsWith(close)) { math = close; return "formulaStart"; }
      return "formula";
    }
    if (s.includes("|")) return "literal";
    if (/^#{1,6}\s/.test(s)) return "heading";
    if (section.test(unbold(s))) return "chapter";
    if (term.test(s)) return "definition";
    return "prose";
  });
}

function unbold(line: string) {
  return line.startsWith("**") && line.endsWith("**") ? line.slice(2, -2).trim() : line;
}

export function structureLesson(text: string, streaming = false): string {
  if (!text.includes("、") && !text.includes("第")) return text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(eol);
  const tail = streaming ? lines.pop() : undefined;
  const kinds = classify(lines);
  const chapters = kinds.flatMap((type, i) => type === "chapter" ? [i] : []);
  if (!chapters.length || kinds.includes("heading")) return text;
  const first = kinds.findIndex(type => type !== "empty");
  const hasTitle = first < chapters[0] && kinds[first] === "prose" && title.test(unbold(lines[first].trim())) &&
    kinds.slice(first + 1, chapters[0]).every(type => type === "empty");
  const named = hasTitle && /讲义|教程|笔记|提纲|知识点/.test(lines[first]);
  const body = kinds.slice(chapters[0] + 1);
  if (!body.some(type => type === "prose" || type === "definition" || type === "formula")) return text;
  if (!named && (chapters.length < 2 || !chapters.some(i => teaching.test(lines[i])))) return text;

  const result: string[] = [];
  let separateNext = false;
  for (const [i, line] of lines.entries()) {
    const type = kinds[i];
    const level = i === first && hasTitle ? "# " : type === "chapter" ? "## " : "";
    const definition = type === "definition" && i > chapters[0];
    const block = !!level || type === "formula";
    if ((separateNext || block || definition || type === "formulaStart") && line.trim() && result.length && result[result.length - 1].trim()) {
      result.push("");
    }
    const content = definition ? line.replace(term, (_, label: string, colon: string, rest: string) =>
      label.startsWith("**") ? line : "**" + label.trimEnd() + "**" + colon + rest) : line;
    result.push(level + content);
    separateNext = block || type === "formulaEnd";
  }
  if (tail !== undefined) result.push(tail);
  return result.join(eol);
}
