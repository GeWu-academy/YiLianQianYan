import { useId } from "react";
import WorkspaceIcon, { type WorkspaceIconName } from "../../components/ui/WorkspaceIcon";

// Small folded illustrations for the built-in shortcuts. Other apps retain
// their own catalog icons, including new tools added to the launcher.
const glyphs = {
  chat: ["#ac81ff","#6940e1",<>
    <path d="M7 21Q7 7 22 7h20q15 0 15 14v15q0 13-15 13H29L16 58v-9Q7 47 7 37Z"/>
    <path d="M32 15q1 12 13 13-12 1-13 13-1-12-13-13 12-1 13-13" fill="white"/>
    <path d="m45 13 1.5 4.5L51 19l-4.5 1.5L45 25l-1.5-4.5L39 19l4.5-1.5Z" fill="#ffe5fd"/>
  </>],
  workspaces: ["#7acaff","#3774ee",<>
    <path d="M4 17q0-7 7-7h13l7 7h21q7 0 7 7v23q0 7-8 7H11q-7 0-7-7Z" fill="#507ce5"/>
    <rect x="11" y="21" width="41" height="20" rx="3" fill="#e1f4ff" transform="rotate(-5 31 31)"/>
    <path d="M4 31q0-6 6-6h44q7 0 6 7l-2 15q-1 7-8 7H13q-7 0-8-7Z"/>
    <rect x="37" y="33" width="15" height="3" rx="1.5" fill="#ccf3ff"/>
  </>],
  knowledge: ["#58dfc2","#059c8a",<>
    <path d="M8 11q16-2 24 6 9-8 24-6v39q-14-1-24 5-9-6-24-5Z" fill="#168e8a"/>
    <path d="M4 14q17-2 28 6v36Q20 49 4 51Z"/>
    <path d="M60 14q-17-2-28 6v36q12-7 28-5Z"/>
    <path d="M32 20v34m8-25 12-3M12 26l12 3m-12 5 10 2.5" fill="none" stroke="#d4fff4" strokeWidth="3" strokeLinecap="round"/>
  </>],
  memory: ["#ff9cc9","#e04b95",<>
    {[0,60,120,180,240,300].map(angle=><ellipse key={angle} cx="32" cy="18" rx="10.5" ry="15" transform={"rotate("+angle+" 32 32)"} opacity=".85"/>)}
    <circle cx="32" cy="32" r="8" fill="#fff0fa"/>
  </>],
  connectors: ["#ffc671","#f07a36",<>
    <path d="M17 17h30v30H17Z" stroke="#ffaf5e" strokeWidth="5" fill="none"/>
    <rect x="5" y="5" width="24" height="24" rx="7"/>
    <rect x="36" y="36" width="22" height="22" rx="7"/>
    <rect x="37" y="6" width="20" height="20" rx="6" fill="#ffd297"/>
    <circle cx="17" cy="47" r="10"/>
  </>],
  agents: ["#9d9bff","#564ccd",<>
    <path d="M32 10v9" stroke="#8076ea" strokeWidth="4"/>
    <circle cx="32" cy="9" r="5"/>
    <rect x="3" y="27" width="58" height="18" rx="7" fill="#7061cf"/>
    <rect x="8" y="16" width="48" height="39" rx="15"/>
    <rect x="15" y="24" width="34" height="22" rx="10" fill="#eeedff"/>
    <path d="M25 33v5m14-5v5" stroke="#6554de" strokeWidth="4" strokeLinecap="round"/>
  </>],
  capabilities: ["#66c7ff","#3385db",<>
    <path d="m32 4 25 14-25 14L7 18Z" fill="#83daff"/>
    <path d="m5 21 25 14v26L5 47Z"/>
    <path d="M59 21 34 35v26l25-14Z" fill="#478cf0"/>
    <path d="M18 12 44 27v12" stroke="#d9f8ff" fill="none" strokeWidth="4"/>
  </>],
} as const;

export default function DesktopGlyph({id, fallback}: { id: string; fallback:WorkspaceIconName }) {
  const gradient = useId();
  const glyph = glyphs[id as keyof typeof glyphs];
  if(!glyph) return <WorkspaceIcon name={fallback} size={40} variant="color"/>;
  return <svg className="desktop-glyph" viewBox="0 0 64 64" aria-hidden="true" fill={"url(#"+gradient+")"}>
    <defs><linearGradient id={gradient} x1="0" x2=".4" y1="0" y2="1">
      <stop stopColor={glyph[0]}/><stop offset="1" stopColor={glyph[1]}/>
    </linearGradient></defs>
    {glyph[2]}
  </svg>;
}
