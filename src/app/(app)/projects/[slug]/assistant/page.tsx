import { OpenInAssistantDock } from "@/components/control/assistant-provider";
import { Card, CardHeader } from "@/components/control/ui";
import { notFound } from "next/navigation";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";
import { currentUser } from "../../../data";

/** The project's conversation lives in the Assistant dock of the shell: this page opens or activates it there. */
export default async function AssistantPage({ params }: PageProps<"/projects/[slug]/assistant">) {
  const { slug } = await params;
  const user = await currentUser();
  const { service } = getControlPlane();
  let project;
  try {
    project = await service.project(user.id, slug);
  } catch (error) {
    // A project of another owner is not found, as on every project page.
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  return (
    <Card className="p-5">
      <CardHeader title="Veqi" description="Ask about this project; Veqi reads its state and can propose an exploration or a mission." />
      <OpenInAssistantDock slug={project.slug} title={project.name} />
    </Card>
  );
}
