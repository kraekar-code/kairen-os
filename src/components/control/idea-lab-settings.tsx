import type { IdeaLabPreference } from "@/lib/idea-lab/strategist";
import type { ActionState } from "./action-state";
import { HistoryImportForm, PreferenceForm, ThemeListForm, type SettingsFormAction } from "./idea-lab-settings-forms";
import { Card, CardHeader, EmptyState, relativeTime } from "./ui";

/**
 * The Idea Lab settings: every preference the decisions taught or the owner
 * edited, each editable and deletable, with the concept it was learnt from,
 * then the theme list the Analyst uses.
 */
export function IdeaLabSettings({
  preferences,
  themes,
  conceptTitles,
  update,
  remove,
  saveThemes,
  importHistory,
  now,
}: {
  preferences: IdeaLabPreference[];
  themes: readonly string[];
  /** Concept titles by id, for the concept a preference was learnt from. */
  conceptTitles: Record<string, string>;
  update: (id: string) => SettingsFormAction;
  remove: (id: string) => () => Promise<ActionState>;
  saveThemes: SettingsFormAction;
  /** The Instagram history import; undefined while the flag `idea-lab-launch` is off, which hides it. */
  importHistory?: SettingsFormAction;
  now: number;
}) {
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Preferences" description="What your decisions on concepts taught the Strategist. It reads every preference on its next run." count={preferences.length} />
        {preferences.length ? (
          <ul className="divide-y divide-surface-border">
            {preferences.map((preference) => {
              const concept = preference.derivedFromConceptId ? conceptTitles[preference.derivedFromConceptId] : undefined;
              return (
                <li key={preference.id} data-preference={preference.id} className="space-y-1.5 px-5 py-3.5">
                  <PreferenceForm preference={preference} update={update(preference.id)} remove={remove(preference.id)} />
                  <p className="text-[11px] text-muted-foreground">
                    {concept ? `Learnt from “${concept}”` : "Not linked to a concept"} · updated {relativeTime(preference.updatedAt, now)}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState title="No preference yet">Each decision on a concept can teach one.</EmptyState>
        )}
      </Card>
      <Card>
        <CardHeader title="Themes" description="The themes the Analyst tags new inspirations with. Analyses already written keep theirs." count={themes.length} />
        <ThemeListForm themes={themes} action={saveThemes} />
      </Card>
      {importHistory ? (
        <Card>
          <CardHeader
            title="Instagram history"
            description="Upload the saved collections of your Instagram data export once: the posts of the “Ideas” collection join the queue as inspirations. Posts already received are skipped."
          />
          <HistoryImportForm action={importHistory} />
        </Card>
      ) : null}
    </div>
  );
}
