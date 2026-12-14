import type { Metadata } from "next";
import { AuthForm } from "@/components/auth-form";
import { PreviewOnboarding } from "@/components/preview-onboarding";
import "../picks-home.css";
export const metadata: Metadata = { title: "Create account" };
export default function SignUpPage() { return process.env.NODE_ENV === "development" && process.env.HUDDLEMARK_VISUAL_PREVIEW === "1" ? <section className="hm-picks hm-signup-preview"><p className="hm-overview-note">Account creation preview only. No account will be registered.</p><PreviewOnboarding/></section> : <AuthForm mode="sign-up" />; }
