import { ChevronUp, Quote, X } from "lucide-react";
import { ComposerPopover } from "./ComposerPopover";
import { quoteLabel } from "./replyDeliverables";

interface Props {
  quotes: string[];
  onChange: (next: string[]) => void;
  focusInput: () => void;
  disabled: boolean;
}

export default function ComposerQuotes({ quotes, onChange, focusInput, disabled }: Props) {
  const remove = (index: number) => {
    onChange(quotes.filter((_, i) => index !== i));
    if (quotes.length === 1) focusInput();
  };
  return <div className="composer-quotes" role="group" aria-label="已引用的内容">
    <ComposerPopover label="查看和编辑引用" disabled={disabled} className="composer-quote-preview"
      trigger={<>
        <Quote size={15} aria-hidden="true" />
        <strong>{quotes.length > 1 ? quotes.length + " 段引用" : "引用"}</strong>
        <span>{quoteLabel(quotes[quotes.length - 1].trim()) || "引用为空"}</span>
        <ChevronUp size={14} aria-hidden="true" />
      </>}>
      {close => <div className="composer-quote-editor">
        <header><strong>编辑引用</strong><button type="button" onClick={() => { close(); focusInput(); }}>完成</button></header>
        {quotes.map((quote, index) => <div key={index}>
          <textarea aria-label={`第 ${index + 1} 段引用`} value={quoteLabel(quote)} readOnly={quoteLabel(quote)!==quote} rows={3} disabled={disabled}
            onChange={e => onChange(quotes.map((value, i) => i === index ? e.target.value : value))} />
          <button type="button" disabled={disabled} title="移除这段引用" aria-label={`移除第 ${index + 1} 段引用`}
            onClick={() => remove(index)}><X size={16} aria-hidden="true" /></button>
        </div>)}
      </div>}
    </ComposerPopover>
    {quotes.length === 1 && <button type="button" className="composer-control" aria-label="移除引用"
      title="移除引用，保留草稿" disabled={disabled} onClick={() => remove(0)}><X size={16} aria-hidden="true" /></button>}
  </div>;
}
