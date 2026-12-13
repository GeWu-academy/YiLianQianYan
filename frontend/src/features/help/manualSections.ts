export interface ManualChapter {
  title: string;
  body: string;
}

export function manualChapters(text: string): ManualChapter[] {
  const chapters: ManualChapter[] = [];
  for (const block of text.replace(/\r\n/g, "\n").split(/^## /gm).slice(1)) {
    const newline = block.indexOf("\n");
    if (newline === -1) continue;
    chapters.push({ title: block.slice(0, newline).trim(), body: block.slice(newline + 1).trim() });
  }
  return chapters;
}

export function findChapters(chapters: ManualChapter[], query: string) {
  const term = query.trim().toLocaleLowerCase();
  return chapters.filter(chapter => !term || (chapter.title + "\n" + chapter.body).toLocaleLowerCase().includes(term));
}
