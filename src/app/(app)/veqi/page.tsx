import { redirect } from "next/navigation";
import { veqiFocusHref } from "@/components/control/veqi-focus-href";

export const dynamic = "force-dynamic";

/**
 * Veqi Focus is a layer over the current page (veqi-focus-layer.tsx), not a
 * page: an old /veqi link (`?c=<id>`, `?project=<slug>`) opens it over the
 * dashboard. Veqi's settings stay on /veqi/settings.
 */
export default async function VeqiFocusPage({ searchParams }: PageProps<"/veqi">) {
  const { c, project } = await searchParams;
  redirect(veqiFocusHref("/", { ...(typeof c === "string" && c ? { conversation: c } : {}), ...(typeof project === "string" && project ? { project } : {}) }));
}
