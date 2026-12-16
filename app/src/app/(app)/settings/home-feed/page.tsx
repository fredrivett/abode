import { requireCompletedSignup } from "@/lib/auth/require-completed-signup";
import { HomeFeedSettings } from "../_components/home-feed-settings";

export default async function HomeFeedSettingsPage() {
  await requireCompletedSignup();

  return (
    <div className="space-y-6">
      <HomeFeedSettings />
    </div>
  );
}
