import {ImageResponse} from "next/og";
import {createElement as h} from "react";
export async function GET(_request:Request,{params}:{params:Promise<{size:string}>}){
 const {size}=await params;if(!["180","192","512"].includes(size))return new Response(null,{status:404});
 const n=Number(size);
 return new ImageResponse(h("div",{style:{width:"100%",height:"100%",display:"flex",alignItems:"center",justifyContent:"center",background:"#0b0e12"}},h("div",{style:{width:n*.48,height:n*.48,border:n*.032+"px solid #d97706",borderRadius:n*.09,transform:"rotate(45deg)",display:"flex",alignItems:"center",justifyContent:"center"}},h("div",{style:{width:n*.13,height:n*.13,borderRadius:"50%",background:"#f59e0b"}}))),{width:n,height:n,headers:{"Cache-Control":"public,max-age=86400,s-maxage=604800"}});
}
