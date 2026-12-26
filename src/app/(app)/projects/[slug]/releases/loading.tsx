import { NextReleaseSkeleton } from "@/components/control/next-release";
import { ReleaseHistorySkeleton } from "@/components/control/release-history";

/** The Releases page while its data loads: under the project header, the Next Release panel's shape, then the release history's. */
export default function ReleasesLoading() {
  return (
    <div className="min-w-0 space-y-6">
      <NextReleaseSkeleton />
      <ReleaseHistorySkeleton />
    </div>
  );
}
