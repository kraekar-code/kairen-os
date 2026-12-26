import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { IdeaLabSettings } from "@/components/control/idea-lab-settings";
import { ButtonLink, PageHeader } from "@/components/control/ui";
import { getIdeaLabSynthesisStore, getIdeaLabThemeStore } from "@/lib/idea-lab/runtime";
import { IDEA_LAB_FLAG, ideaLabEnabled, ideaLabLaunchEnabled, isFeatureBeta } from "@/lib/feature-flags";
import { deletePreferenceAction, importIdeaLabHistoryAction, saveIdeaLabThemesAction, updatePreferenceAction } from "../../actions";
import { currentUser, requestNow } from "../../data";

export const metadata: Metadata = { title: "Settings — Idea Lab — Kairen" };

/** The preferences the Strategist follows, editable and deletable, and the Analyst's theme list. */
export default async function IdeaLabSettingsPage() {
  if (!ideaLabEnabled()) notFound();
  await currentUser();
  const store = getIdeaLabSynthesisStore();
  const [preferences, concepts, themes] = await Promise.all([store.listPreferences(), store.listConcepts(), getIdeaLabThemeStore().getThemes()]);
  const conceptTitles = Object.fromEntries(concepts.map((concept) => [concept.id, concept.title]));
  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Idea Lab"
        title="Settings"
        beta={isFeatureBeta(IDEA_LAB_FLAG)}
        description="The preferences your decisions taught, and the themes the Analyst uses."
        actions={<ButtonLink href="/idea-lab/concepts" size="sm">Concepts</ButtonLink>}
      />
      <IdeaLabSettings
        preferences={preferences}
        themes={themes}
        conceptTitles={conceptTitles}
        update={(id) => updatePreferenceAction.bind(null, id)}
        remove={(id) => deletePreferenceAction.bind(null, id)}
        saveThemes={saveIdeaLabThemesAction}
        importHistory={ideaLabLaunchEnabled() ? importIdeaLabHistoryAction : undefined}
        now={requestNow()}
      />
    </div>
  );
}
