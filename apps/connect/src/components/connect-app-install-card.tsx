import { ArrowUpRight, Smartphone } from "lucide-react";
import { playListing } from "@/lib/one-access";

export function ConnectAppInstallCard() {
  return (
    <aside className="dx-app-install" aria-label="DropX One for Android"
      style={{ display: "grid", gridTemplateColumns: "34px minmax(0, 1fr) auto", gap: 8, padding: "8px 10px", margin: "6px 8px", position: "relative", zIndex: 1 }}>
      <span className="dx-app-install-icon" style={{ width: 34, height: 34, borderRadius: 11 }}>
        <Smartphone aria-hidden="true" />
      </span>
      <span className="dx-app-install-copy">
        <strong>DropX One</strong>
        <span style={{ fontSize: 11, color: "#586077" }}>Android app</span>
      </span>
      <a className="dx-app-install-cta" style={{ gridColumn: "auto", width: "auto", fontSize: 12, minHeight: 44, padding: "0 10px", gap: 4 }}
        href={playListing} referrerPolicy="no-referrer">
        Get on Google Play <ArrowUpRight aria-hidden="true" />
      </a>
    </aside>
  );
}
