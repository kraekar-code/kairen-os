import { ProjectCustomersView } from "@/components/control/customers";
import { customerRows, summarizeCustomers } from "@/lib/control-plane/customers/overview";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser } from "../../../data";

/**
 * The project's customers, read from its application's customers route at
 * page load (docs/control-center/customers.md); without a connection, what
 * to set up.
 */
export default async function ProjectCustomersPage({ params }: PageProps<"/projects/[slug]/customers">) {
  const { slug } = await params;
  const user = await currentUser();
  const { result } = await getControlPlane().service.projectCustomers(user.id, slug);
  const rows = result.state === "ok" ? customerRows(result) : [];
  const summary = result.state === "ok" ? summarizeCustomers(result.response) : undefined;
  return <ProjectCustomersView result={result} rows={rows} summary={summary} />;
}
