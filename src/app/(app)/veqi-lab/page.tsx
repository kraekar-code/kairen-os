import type { Metadata } from "next";
import { VeqiLab } from "@/components/control/veqi-lab";
import { PageHeader } from "@/components/control/ui";

export const metadata: Metadata = { title: "Veqi 3D — Kairen" };

/** A prototype of Veqi in 3D, in its three moods, before it replaces the portrait in the dock. */
export default function VeqiLabPage() {
  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Prototype" title="Veqi 3D" description="Move the pointer: Veqi turns its head toward it. Each mood changes the eyes and the ring." />
      <VeqiLab />
    </div>
  );
}
