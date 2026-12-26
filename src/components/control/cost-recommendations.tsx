"use client";

import { useEffect, useState } from "react";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { RecommendationList, type RecommendationsState } from "./control-center";

const LOAD_FAILED = "Couldn’t load the recommendations.";

/**
 * The Costs page's recommendations, fetched from `GET /api/recommendations`
 * each time the page loads, so newly generated ones show without a deploy.
 * `project` narrows them to one project, as the page's filter does.
 */
export function CostRecommendations({ project }: { project?: string }) {
  // What was loaded, and for which project: another project's result reads as still loading.
  const [loaded, setLoaded] = useState<{ project?: string; state: RecommendationsState }>();
  const state: RecommendationsState = loaded && loaded.project === project ? loaded.state : { status: "loading" };

  useEffect(() => {
    const controller = new AbortController();
    const setState = (next: RecommendationsState) => setLoaded({ project, state: next });
    const url = project ? `/api/recommendations?project=${encodeURIComponent(project)}` : "/api/recommendations";
    fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = (await response.json().catch(() => ({}))) as { recommendations?: RecommendationListItem[]; error?: string };
        if (!response.ok || !Array.isArray(body.recommendations)) setState({ status: "error", message: body.error ?? LOAD_FAILED });
        else setState({ status: "ready", recommendations: body.recommendations });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error", message: LOAD_FAILED });
      });
    return () => controller.abort();
  }, [project]);

  return <RecommendationList state={state} />;
}
