// Transfer a search term to the mounted conversation without putting it in
// navigation history, the address bar, or the saved command list.
let pending: {id: string; phrase: string} | undefined;
export function prepareMessageFocus(id: string, phrase: string) {
  const next = {id, phrase};
  pending = next;
  window.setTimeout(() => { if (pending === next) pending = undefined; }, 15000);
}

export function highlightMessage(target: HTMLElement, id: string) {
  if (!pending || pending.id !== id) return;
  const phrase = pending.phrase.toLowerCase();
  pending = undefined;
  if (!phrase || !CSS.highlights) return;
  const roots = target.querySelectorAll(".conversation-markdown, .conversation-message-user > p, .sent-quotes blockquote");
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let text = "";
    const nodes: {node: Text; start: number}[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.parentElement?.closest("button,.reply-code-heading")) continue;
      nodes.push({node, start:text.length});
      text += node.data;
    }
    const start = text.toLowerCase().indexOf(phrase);
    if (start < 0) continue;
    const end = start + phrase.length;
    const from = nodes.find(n => n.start + n.node.length > start);
    const to = nodes.find(n => n.start + n.node.length >= end);
    if (!from || !to) continue;
    const folded = root.closest("details");
    if (folded) folded.open = true;
    const range = document.createRange();
    range.setStart(from.node, start-from.start);
    range.setEnd(to.node, end-to.start);
    const hit = new Highlight(range);
    CSS.highlights.set("chat-search-hit",hit);
    window.setTimeout(() => {
      if (CSS.highlights.get("chat-search-hit") === hit) CSS.highlights.delete("chat-search-hit");
    },6500);
    return range.getBoundingClientRect();
  }
}
