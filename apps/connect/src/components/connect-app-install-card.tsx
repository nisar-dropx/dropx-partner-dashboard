"use client";

import { ArrowUpRight, ShieldCheck, Smartphone } from "lucide-react";
import { playListing } from "@/lib/one-access";

export function ConnectAppInstallCard() {
  return (
    <aside className="dx-app-install-card">
      <span className="dx-app-install-icon"><Smartphone /></span>
      <span className="dx-app-install-copy">
        <small>Android app</small>
        <strong>Take DropX One with you</strong>
      </span>
      <a className="dx-app-install-cta" href={playListing}><ArrowUpRight />Google Play</a>
      <span className="dx-app-install-trust"><ShieldCheck />Official DropX release</span>
    </aside>
  );
}
