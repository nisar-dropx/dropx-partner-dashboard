import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function LossesPage() {
  // Keep the menu on pending disputes even after the monthly recovery cutoff.
  redirect("/team-ops/losses/nl?view=initial");
}
