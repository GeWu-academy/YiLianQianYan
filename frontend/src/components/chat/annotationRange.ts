import type { AnnotationAnchor, AnnotationContext } from "../../api/annotations";

export const passageSelector = ".conversation-markdown, .conversation-message-user > p, .reply-receipt > p, .sent-quotes > blockquote";
interface Span { start: number; end: number }
interface Equation extends Span { source: string }
interface Block extends Span { passage: number; tag: string }
interface Source {text: string; equations: Equation[]; blocks: Block[]}

// Only rendered passage text participates in offsets. MathML repeats the visible KaTeX
// expression and copy controls can change labels between selection and replay.
export function articleText(article: HTMLElement) {
  const pieces: {node: Text; start: number; end: number}[] = [];
  const equations: Equation[] = [], blocks: Block[] = [];
  let text = "";
  for (const [id, passage] of article.querySelectorAll(passageSelector).entries()) {
    if (text) text += "\n";
    let lastBlock: Element | null = null, lastMath: Element | null = null;
    let currentEquation: Equation | undefined;
    const walker = document.createTreeWalker(passage, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      const parent = node.parentElement!;
      if (!node.length || parent.closest('button,.reply-code-heading,.katex-mathml,[hidden],[aria-hidden="true"]:not(.katex-html)')) continue;
      const start = text.length, end = start + node.length;
      pieces.push({node, start, end});
      text += node.data;
      const math = parent.closest(".katex");
      if (lastMath !== math) {
        const source = math?.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        currentEquation = source ? {start, end, source} : undefined;
        if (currentEquation) equations.push(currentEquation);
        lastMath = math;
      }
      if (currentEquation) currentEquation.end = end;
      if (!node.data.trim()) continue;
      const block = parent.closest("p,li,h1,h2,h3,h4,h5,h6,pre,td,th,.lesson-equation") ?? passage;
      if (block !== lastBlock) blocks.push({start, end, passage: id, tag: block.tagName});
      else blocks[blocks.length - 1].end = end;
      lastBlock = block;
    }
  }
  return {pieces, text, equations, blocks};
}

// Keep offsets in rendered UTF-16 positions. Replace whole expressions in the
// excerpt only, since KaTeX orders fraction and subscript glyphs for layout.
export function excerpt({text, equations}: Pick<Source, "text"|"equations">, start: number, end: number) {
  let result = "";
  for (const eq of equations) {
    if (eq.start < start || eq.end > end) continue;
    result += text.slice(start, eq.start) + eq.source;
    start = eq.end;
  }
  return result + text.slice(start, end);
}

export function captureAnchor(article: HTMLElement, range: Range): AnnotationAnchor | null {
  const index = articleText(article), {text, pieces} = index;
  const selected = pieces.filter(piece => range.intersectsNode(piece.node));
  const first = selected[0], last = selected[selected.length - 1];
  if (!first) return null;
  const from = first.start + (range.startContainer === first.node ? range.startOffset : 0);
  const to = last.node === range.endContainer ? last.start + range.endOffset : last.end;
  const raw = text.slice(from, to), quote = raw.trim();
  if (!quote) return null;
  const start = from + raw.length - raw.trimStart().length;
  const end = start + quote.length;
  return {message_id: article.dataset.messageId!, start, end, quote: excerpt(index, start, end)};
}

export function findAnchor(text: string, {start, end, quote}: AnnotationAnchor) {
  if (text.slice(start, end) === quote) return start;
  // Layout may change when reopening a conversation. Never guess among duplicates.
  const other = text.indexOf(quote);
  return other >= 0 && other === text.lastIndexOf(quote) ? other : -1;
}

function bounds(index: Source, anchor: AnnotationAnchor): Span | undefined {
  const {start, end, quote} = anchor;
  if (end <= index.text.length && excerpt(index, start, end) === quote) return {start, end};
  // Existing notes used the original visible glyphs, including for equations.
  const match = findAnchor(index.text, anchor);
  if (match >= 0) return {start: match, end: match + quote.length};
  const equations = index.equations.filter(eq => eq.source === quote);
  return equations.length === 1 ? equations[0] : undefined;
}

export function nearbyContext(index: Source, anchor: AnnotationAnchor): AnnotationContext | undefined {
  const span = bounds(index, anchor);
  if (!span) return;
  const {blocks, equations} = index;
  const lo = blocks.findIndex(b => b.end > span.start);
  const hi = blocks.findIndex(b => b.end >= span.end);
  if (lo < 0 || hi < lo) return;
  const first = blocks[lo], last = blocks[hi];
  const previous = blocks[lo - 1], next = blocks[hi + 1];
  const related = (a: Block, b: Block | undefined) => b && a.passage === b.passage &&
    !/^(PRE|TD|TH)$/.test(a.tag) && !/^(PRE|TD|TH)$/.test(b.tag);
  const touched = equations.filter(eq => eq.start < span.end && eq.end > span.start);
  const left = touched.length ? Math.min(span.start, touched[0].start) : span.start;
  const right = touched.length ? Math.max(span.end, touched[touched.length - 1].end) : span.end;
  const before = [
    related(first, previous) && !/^H\d$/.test(first.tag) && excerpt(index, previous.start, previous.end),
    excerpt(index, first.start, left),
  ].filter(Boolean).join("\n").trim();
  const after = [
    excerpt(index, right, last.end),
    related(last, next) && !/^H\d$/.test(next.tag) && excerpt(index, next.start, next.end),
  ].filter(Boolean).join("\n").trim();
  const formula = touched.map(eq => eq.source).join("\n");
  const context: AnnotationContext = {
    before: Array.from(before).slice(-280).join(""),
    after: Array.from(after).slice(0, 280).join(""),
  };
  if (formula && Array.from(formula).length <= 1000) context.formula = formula;
  return before || after || context.formula ? context : undefined;
}

export function restoreRange(index: ReturnType<typeof articleText>, anchor: AnnotationAnchor) {
  const span = bounds(index, anchor);
  if (!span) return null;
  const {start, end} = span, {pieces} = index;
  const first = pieces.find(piece => piece.end > start);
  const last = pieces.find(piece => piece.end >= end);
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

export function highlight(name: string, ranges: Range[]) {
  if (!CSS.highlights || !ranges.length) return;
  const set = CSS.highlights.get(name) ?? new Highlight();
  for (const range of ranges) set.add(range);
  CSS.highlights.set(name, set);
  return () => {
    for (const range of ranges) set.delete(range);
    if (!set.size) CSS.highlights.delete(name);
  };
}
