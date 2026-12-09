"use client";
import {useEffect} from "react";
export function PwaRegistration(){
 useEffect(()=>{if("serviceWorker" in navigator&&window.isSecureContext)void navigator.serviceWorker.register("/huddlemark-sw.js",{scope:"/"}).catch(()=>undefined);},[]);
 return null;
}
