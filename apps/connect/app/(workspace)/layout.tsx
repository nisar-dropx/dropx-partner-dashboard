import { minimumBuild, oneAccess } from "@/lib/one-access";
import { ConnectAppInstallCard } from "@/components/connect-app-install-card";
import { OneAndroidGate } from "@/components/one-android-gate";
import { Suspense, type ReactNode } from "react";
import { headers } from "next/headers";
import { ConnectLoginFlow, ConnectShellFallback } from "@/components/connect-login-flow";

// Keep the authenticated shell and its pending access checks mounted when the
// catch-all screen segment changes. Public pages remain outside this group.
export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const request = headers();
  const action = oneAccess(request.get("user-agent") ?? "", request.get("sec-ch-ua-platform"), minimumBuild());
  if (action === "update") return <OneAndroidGate />;
  const showAppInstallCard = !action && !/DropXOneNative|iPhone|iPad|iPod/i.test(request.get("user-agent") ?? "");

  return (
    <main className="connect-page dx-web-page">
      <section className="connect-shell" aria-label="DropX One">
        {action === "prompt" && <ConnectAppInstallCard />}
        <Suspense fallback={<ConnectShellFallback />}>
          <ConnectLoginFlow showAppInstallCard={showAppInstallCard} />
        </Suspense>
        {children}
      </section>
    </main>
  );
}
