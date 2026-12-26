import type { Metadata } from "next";
import { createProjectAction } from "@/app/(app)/actions";
import { ProjectForm } from "@/components/control/ProjectForm";
import { PageHeader } from "@/components/control/ui";
import { currentUser } from "../../data";

export const metadata: Metadata = { title: "New project — Kairen" };

export default async function NewProjectPage() {
  await currentUser();
  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Projects" title="Create a project" description="Describe the product and connect its repository: your AI team works on it. You can change everything later." />
      <div className="mt-4 rounded-2xl border border-surface-border bg-surface px-5 sm:px-7">
        <ProjectForm action={createProjectAction} submitLabel="Create project" />
      </div>
    </div>
  );
}
