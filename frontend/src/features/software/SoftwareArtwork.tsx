import { useId } from "react";
import { AppWindow, ArrowDownLeft, Boxes, Laptop, MessageCircle, Plus, Unplug } from "lucide-react";
import type { SoftwareRegistration } from "../../api/software";
import ProgramIcon from "../../surfaces/desktop/ProgramIcon";

export function SoftwareMark({app}: {app:SoftwareRegistration}) {
  const Icon = app.adapter === "wechat" ? MessageCircle : AppWindow;
  return <span aria-hidden="true" className="sw-app-mark" data-adapter={app.adapter === "wechat" ? "chat" : "software"}>
    <ProgramIcon app={app} size={28} fallback={<Icon size={21} strokeWidth={1.7}/>}/>
  </span>;
}

type Scene = "start" | "connect" | "independent" | "away" | "hidden" | "lost";
const symbols = { start:Plus, connect:Laptop, independent:ArrowDownLeft, away:Boxes, hidden:AppWindow, lost:Unplug };

// A small two-window drawing, separate from the live native viewport.
export function SoftwareArtwork({scene}: {scene: Scene}) {
  const id = useId().replace(/:/g, "");
  const Symbol = symbols[scene];
  return <div aria-hidden="true" className="sw-artwork" data-scene={scene}>
    <svg viewBox="0 0 248 160" fill="none">
      <defs>
        <linearGradient id={id+"back"} x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#A3B7FD"/><stop offset="1" stopColor="#C493EF"/>
        </linearGradient>
        <linearGradient id={id+"front"} x1="0" y1="0" x2=".95" y2="1">
          <stop stopColor="#FFE8F1"/><stop offset="1" stopColor="#E980B0"/>
        </linearGradient>
        <linearGradient id={id+"shine"} x1="0" y1="0" x2=".75" y2="1">
          <stop stopColor="#FFF" stopOpacity=".96"/><stop offset="1" stopColor="#FBF9FF" stopOpacity=".82"/>
        </linearGradient>
      </defs>
      <g strokeWidth="1.8" strokeLinecap="round">
        <path stroke="#A79BE0" d="M30 84h8m-4-4v8m151-66h9m-4.5-4.5v9"/>
        <path stroke="#E994BB" d="M50 39h11m-5.5-5.5v11m147 19h7m-3.5-3.5v7"/>
        <path stroke="#B4ACE3" strokeDasharray="1 6" d="M39 99c-24-11-33-36-8-43m176 23c21 17 22 45-29 56"/>
      </g>
      <g transform="rotate(10 135 70)">
        <rect x="81" y="24" width="109" height="84" rx="13" fill={`url(#${id}back)`} stroke="#fff"/>
        <path d="M82 44h107" stroke="#fff" opacity=".62"/>
        <circle cx="92" cy="35" r="2.2" fill="white"/><circle cx="100" cy="35" r="2.2" fill="white" opacity=".63"/>
      </g>
      <g transform="rotate(-6 112 90)">
        <rect x="50" y="45" width="125" height="91" rx="14" fill={`url(#${id}front)`} stroke="white" strokeWidth="1.6"/>
        <rect x="55" y="65" width="115" height="66" rx="9" fill={`url(#${id}shine)`}/>
        <g fill="#fff"><circle cx="62" cy="55" r="2.4"/><circle cx="71" cy="55" r="2.4"/><circle cx="80" cy="55" r="2.4"/></g>
        <path d="M89 66v64M65 81h12M65 91h9M65 101h13" stroke="#C881A5" strokeWidth="2.5" opacity=".42" strokeLinecap="round"/>
        <rect x="99" y="77" width="22" height="21" rx="5" fill="#D7CDF5"/>
        <rect x="126" y="77" width="22" height="21" rx="5" fill="#F8C6DE"/>
        <path d="M100 108h46m-46 8h31" stroke="#C8B6D1" strokeWidth="3" opacity=".65" strokeLinecap="round"/>
      </g>
    </svg>
    <span><Symbol size={24} strokeWidth={2}/></span>
  </div>;
}
