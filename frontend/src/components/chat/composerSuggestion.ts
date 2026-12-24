type TextSuggestion = string | { template: string } | { prefix: string };
export type ComposerSuggestion = TextSuggestion | { quote: string };

// Keep the draft editable. Only format the excerpts when the user sends it.
export function composeWithQuotes(draft: string, quotes: readonly string[]) {
  const text = draft.trim();
  const excerpts = quotes.map(quote => quote.trim()).filter(Boolean);
  if (!excerpts.length) return text;
  const prefix = text.match(/^(?:新任务|并行任务|闲聊|并行聊天)\s*[:：]\s*/)?.[0] ?? "";
  if (prefix && prefix === text) return text;
  const body = excerpts.map(quote => quote.replace(/\r\n?/g, "\n").split("\n").map(line => "> " + line).join("\n"));
  return prefix + [...body, text.slice(prefix.length)].join("\n\n").trimEnd();
}

// Only fold leading Markdown quotes when a separate question follows them.
export function splitQuotedMessage(content: string) {
  if (!content.startsWith("> ")) return null;
  const blocks = content.split("\n\n");
  const quotes: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    if (!lines.every(line => line.startsWith("> "))) break;
    quotes.push(lines.map(line => line.slice(2)).join("\n"));
  }
  const question = blocks.slice(quotes.length).join("\n\n");
  return quotes.length && question.trim() ? { quotes, question } : null;
}

interface InsertedTemplate {
  original: string;
  value: string;
}

// An unchanged suggestion can be swapped. Typing, voice input, and external
// excerpts become part of the draft and are retained on the next insertion.
export function insertSuggestion(draft: string, suggestion: TextSuggestion, previous?: InsertedTemplate) {
  if (typeof suggestion !== "string" && "prefix" in suggestion) {
    // Explicit parallel tasks are recognized only at the start of the message.
    const value = draft.startsWith(suggestion.prefix) ? draft : suggestion.prefix + draft;
    return { value, start: value.length, end: value.length, template: undefined };
  }
  const template = typeof suggestion !== "string";
  // Textarea selection offsets count Windows line breaks as one character.
  const text = (template ? suggestion.template : suggestion).replace(/\r\n?/g, "\n");
  const original = template && previous?.value === draft ? previous.original : draft;
  const prefix = original && !original.endsWith("\n") ? original + "\n" : original;
  const value = prefix + text;
  const field = /【[^】\n]+】|\[[^\]\n]+\](?!\()/.exec(text);
  const start = field ? prefix.length + field.index : value.length;
  const end = start + (field?.[0].length ?? 0);
  return { value, start, end, template: template ? { original, value } : undefined };
}
