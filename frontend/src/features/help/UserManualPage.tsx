import { useState } from "react";
import ReactMarkdown from "react-markdown";
import { Link, useLocation } from "react-router-dom";
import PageShell from "../../components/layout/PageShell";
import { Button, Input } from "../../components/ui";
import { findChapters, manualChapters } from "./manualSections";
import manual from "./user-manual.md?raw";
import "./userManual.css";

const chapters = manualChapters(manual);

function linkedTitle(hash: string) {
  try { return decodeURIComponent(hash.slice(1)); } catch { return ""; }
}

export default function UserManualPage() {
  const { hash } = useLocation();
  const [query, setQuery] = useState("");
  const matching = findChapters(chapters, query);
  const requested = linkedTitle(hash);
  const current = matching.find(chapter => chapter.title === requested) ?? matching[0];

  return <PageShell title="用户手册" variant="workspace" className="user-manual-page" contentClassName="user-manual-layout">
    <aside aria-label="查找帮助" className="manual-index">
      <Input type="search" value={query} onChange={event => setQuery(event.target.value)}
        aria-label="在手册中查找" placeholder="想做什么？例如：打开文件" />
      <nav aria-label="手册目录">
        {matching.map(chapter => <Link key={chapter.title} to={{ hash: encodeURIComponent(chapter.title) }}
          aria-current={chapter.title === current?.title ? "page" : undefined}>{chapter.title}</Link>)}
      </nav>
    </aside>
    {current ? <article className="user-manual-body" key={current.title} aria-labelledby="manual-heading">
      <h2 id="manual-heading">{current.title}</h2>
      <ReactMarkdown components={{
        a: ({ href, children }) => href?.startsWith("/") ? <Link to={href}>{children}</Link> : <a href={href}>{children}</a>,
      }}>{current.body}</ReactMarkdown>
    </article> : <section className="user-manual-body"><h2>没找到这一项</h2>
      <Button variant="secondary" onClick={() => setQuery("")}>查看全部主题</Button></section>}
  </PageShell>;
}
