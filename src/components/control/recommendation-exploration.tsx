"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { buttonClass } from "./ui";

const OPEN_FAILED = "Couldn’t open the exploration. Try again.";

/**
 * A cost recommendation's "Start exploration": opens an exploration in the
 * Kairen platform project seeded with the recommendation
 * (`POST /api/recommendations/<id>/exploration`) and goes to it, so the owner
 * discusses it before any mission exists. Once one was opened, a link to it
 * takes the button's place, so no second one is made; a recommendation a
 * mission was created from before (#42) keeps its link to that mission.
 */
export function RecommendationExplorationAction({ recommendation }: { recommendation: Pick<RecommendationListItem, "id" | "createdMission" | "createdExploration"> }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [opened, setOpened] = useState<{ href: string; number: number }>();

  const linked = recommendation.createdExploration;
  const exploration = opened ?? (linked && { href: `/projects/${encodeURIComponent(linked.projectSlug)}/explore/${linked.number}`, number: linked.number });
  if (exploration) {
    return (
      <Link href={exploration.href} className="text-xs font-medium text-accent-strong hover:underline">
        Open Exploration #{exploration.number} →
      </Link>
    );
  }
  const mission = recommendation.createdMission;
  if (mission) {
    return (
      <Link href={`/projects/${encodeURIComponent(mission.projectSlug)}/missions/${mission.number}`} className="text-xs font-medium text-accent-strong hover:underline">
        View Mission #{mission.number} →
      </Link>
    );
  }

  async function explore() {
    setPending(true);
    setError(undefined);
    try {
      const response = await fetch(`/api/recommendations/${encodeURIComponent(recommendation.id)}/exploration`, { method: "POST" });
      const body = (await response.json().catch(() => ({}))) as { href?: string; exploration?: { number: number }; error?: string };
      if (!response.ok || !body.href || !body.exploration) {
        setError(body.error ?? OPEN_FAILED);
        return;
      }
      setOpened({ href: body.href, number: body.exploration.number });
      router.push(body.href);
    } catch {
      setError(OPEN_FAILED);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button type="button" onClick={explore} disabled={pending} className={buttonClass("secondary", "sm")}>
        {pending ? "Opening…" : "Start exploration"}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger-strong">
          {error}
        </p>
      ) : null}
    </div>
  );
}
