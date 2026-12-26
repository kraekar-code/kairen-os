import type { DocumentationUpdateProposal, ISODateTime, Project } from "./domain/types";
import { RevisionConflictError, type ControlStore } from "./store/store";

/**
 * Accepting a knowledge_update decision (Mission #54): the Product Owner's
 * proposed brief and knowledge are written to the project, unless the human
 * edited them since the proposal.
 */

type DocumentName = "brief" | "knowledge";

const DOCUMENTS: readonly DocumentName[] = ["brief", "knowledge"];

export type DocumentationUpdateOutcome =
  /** Written: the project as stored now, and the documents that changed (none when they already read as proposed). */
  | { kind: "applied"; project: Project; documents: DocumentName[] }
  /** A document was edited since the proposal: nothing is written, the human decides again. */
  | { kind: "edited"; documents: DocumentName[] }
  /** Someone else kept writing the project: nothing is written. */
  | { kind: "conflict" }
  | { kind: "missing" };

/** The proposed documents that no longer read as they did when the update was proposed, nor as proposed. */
export function editedDocuments(project: Pick<Project, DocumentName>, proposal: DocumentationUpdateProposal): DocumentName[] {
  return DOCUMENTS.filter((name) => {
    const change = proposal[name];
    return change !== undefined && project[name] !== change.before && project[name] !== change.after;
  });
}

/**
 * Writes the proposal through `store.updateProject`, first at the revision the
 * proposal was made against. When the project was written since, it is read
 * again and diffed once more: if the proposed documents still read as they did
 * (the edit was elsewhere, its settings say), the write is retried once at the
 * latest revision; if one of them was edited, or the retry loses too, nothing
 * is written and the outcome says why.
 */
export async function applyDocumentationUpdate(store: ControlStore, projectId: string, proposal: DocumentationUpdateProposal, now: ISODateTime): Promise<DocumentationUpdateOutcome> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const current = await store.getProject(projectId);
    if (!current) return { kind: "missing" };
    const edited = editedDocuments(current, proposal);
    if (edited.length > 0) return { kind: "edited", documents: edited };
    const documents = DOCUMENTS.filter((name) => proposal[name] !== undefined && current[name] !== proposal[name]!.after);
    if (documents.length === 0) return { kind: "applied", project: current, documents };
    const next: Project = { ...current, updatedAt: now, revision: attempt === 0 ? (proposal.projectRevision ?? current.revision) : current.revision };
    for (const name of documents) next[name] = proposal[name]!.after;
    try {
      return { kind: "applied", project: await store.updateProject(next), documents };
    } catch (error) {
      if (!(error instanceof RevisionConflictError)) throw error;
    }
  }
  return { kind: "conflict" };
}
