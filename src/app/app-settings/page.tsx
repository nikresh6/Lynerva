import type {Metadata} from "next";
import {AppSettings} from "@/components/app-settings";
export const metadata:Metadata={title:"App and notifications",description:"Install Huddlemark and manage research digests."};
export default function Page(){return <AppSettings/>;}
