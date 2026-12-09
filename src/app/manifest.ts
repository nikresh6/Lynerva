import type { MetadataRoute } from "next";
export default function manifest():MetadataRoute.Manifest{
 return {id:"/",name:"Huddlemark",short_name:"Huddlemark",description:"NFL research, saved results and model context.",start_url:"/",scope:"/",display:"standalone",background_color:"#0b0e12",theme_color:"#0b0e12",icons:[{src:"/pwa-icon/192",sizes:"192x192",type:"image/png",purpose:"any"},{src:"/pwa-icon/512",sizes:"512x512",type:"image/png",purpose:"any"},{src:"/pwa-icon/512",sizes:"512x512",type:"image/png",purpose:"maskable"}]};
}
