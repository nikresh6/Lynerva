"use client";
import Link from "next/link";
import {usePathname} from "next/navigation";
import {House,Search,ChartNoAxesCombined,Radio,UserRound,Bell,ChevronRight} from "lucide-react";
import {ThemeToggle} from "./theme-toggle";
const nav=[{label:"Home",href:"/",icon:House},{label:"Explore",href:"/explore",icon:Search},{label:"Results",href:"/results",icon:ChartNoAxesCombined},{label:"Intelligence",href:"/intelligence",icon:Radio},{label:"Profile",href:"/profile",icon:UserRound}];
function section(path:string){if(path==="/")return "/";if(path.startsWith("/results")||path.startsWith("/research"))return "/results";if(path.startsWith("/intelligence")||path.startsWith("/sources")||path.startsWith("/live"))return "/intelligence";if(path.startsWith("/explore")||path.startsWith("/builder"))return "/explore";return "/profile";}
export function AppShell({children,preview}:{children:React.ReactNode;preview:boolean}){
 const path=usePathname(),active=section(path),name=nav.find(n=>n.href===active)?.label;
 return <div className="hm-shell"><aside className="hm-sidebar"><Link href="/" prefetch={false} className="hm-brand"><span className="hm-brand-icon">H</span><span>huddlemark</span></Link><div className="h-8"/><nav aria-label="Desktop navigation">{nav.map(({href,label,icon:Icon})=><Link key={href} href={href} prefetch={false} className={"hm-nav "+(active===href?"hm-nav-active":"")} aria-current={active===href?"page":undefined}><Icon size={19} strokeWidth={1.8}/>{label}{active===href?<ChevronRight className="ml-auto" size={15}/>:null}</Link>)}</nav><div className="mt-auto border-t pt-4"><p className="hm-kicker px-3">Research only</p><p className="px-3 mt-2 text-xs leading-5 text-muted">Pregame evidence. Published results. No guaranteed outcomes.</p></div></aside>
 <div className="hm-workspace"><header className="hm-topbar"><Link href="/" prefetch={false} className="hm-brand hm-mobile-brand"><span className="hm-brand-icon">H</span><span>huddlemark</span></Link><div className="hidden lg:flex items-center gap-2 text-sm"><span className="font-semibold">{name}</span></div><div className="ml-auto flex items-center gap-2"><Link href="/updates" prefetch={false} className="hm-icon-button" aria-label="Research updates"><Bell size={19}/></Link><ThemeToggle/></div></header>
 {preview?<div className="hm-preview">Read-only preview · saved public data · private accounts disabled</div>:null}
 <main className="hm-content">{children}</main><footer className="hm-footer">Huddlemark · Research estimates, not guarantees.</footer></div>
 <nav className="hm-bottom-nav" aria-label="Mobile navigation">{nav.map(({href,label,icon:Icon})=><Link key={href} href={href} prefetch={false} aria-current={active===href?"page":undefined} className={active===href?"hm-mobile-active":""}><Icon size={21} strokeWidth={active===href?2.3:1.7}/><span>{label}</span></Link>)}</nav></div>;
}
