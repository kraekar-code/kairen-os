import { cx } from "./ui";

/**
 * The control center's few charts, drawn on the server: plain HTML bars
 * and one SVG line, each mark carrying its value in a native tooltip, and
 * every value also written out as text beside the chart. One measure per
 * chart and one scale per axis; the series colors below are a validated
 * categorical palette (identity only; status keeps green, amber and red).
 */

/** Categorical slots in fixed order: a model keeps its color as long as it keeps its rank in the list it belongs to. */
export const SERIES_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4"] as const;

/** What the tail folds into. */
export const OTHER_COLOR = "#aeb4c0";

/** Round up to 1, 2, 2.5 or 5 × 10ⁿ, so axis ticks read cleanly. */
export function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (value <= step * magnitude) return step * magnitude;
  return 10 * magnitude;
}

/** A row of thin columns in the de-emphasis hue, the latest in Kairen blue. Tiny: no axis, the figures beside it carry the values. */
export function Sparkline({ values, titles, label, className }: { values: (number | null)[]; titles: string[]; label: string; className?: string }) {
  const max = Math.max(...values.map((value) => value ?? 0), 0);
  return (
    <div role="img" aria-label={label} className={cx("flex h-9 items-end gap-[2px]", className)}>
      {values.map((value, index) =>
        value === null ? (
          // A gap: the bucket had nothing to average.
          <span key={index} title={titles[index]} data-gap="" className="min-w-0 flex-1" />
        ) : (
          <span
            key={index}
            title={titles[index]}
            className={cx("min-w-0 flex-1 rounded-t-[2px]", index === values.length - 1 ? "bg-accent" : "bg-accent/30")}
            style={{ height: max > 0 && value > 0 ? `${Math.max(6, (value / max) * 100)}%` : "2px", opacity: value > 0 ? undefined : 0.35 }}
          />
        ),
      )}
    </div>
  );
}

export interface TrendPoint {
  value: number;
  /** The tooltip: when, and the value formatted. */
  title: string;
}

function AxisTicks({ max, format }: { max: number; format: (value: number) => string }) {
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {[1, 0.5, 0].map((fraction) => (
        <div key={fraction} className="absolute inset-x-0 flex items-center" style={{ bottom: `${fraction * 100}%`, transform: "translateY(50%)" }}>
          <span className="w-12 shrink-0 pr-2 text-right text-[10px] tabular-nums text-muted">{format(max * fraction)}</span>
          <span className={cx("h-px flex-1", fraction === 0 ? "bg-surface-border-strong" : "bg-surface-border")} />
        </div>
      ))}
    </div>
  );
}

/** Columns over time on one scale: ≤ 24px wide, rounded at the data end, square on the baseline, 2px apart. */
export function ColumnTrend({ points, format, label, height = 112 }: { points: TrendPoint[]; format: (value: number) => string; label: string; height?: number }) {
  const max = niceCeiling(Math.max(...points.map((point) => point.value), 0));
  return (
    <div role="img" aria-label={label} className="relative" style={{ height }}>
      <AxisTicks max={max} format={format} />
      <div className="absolute inset-y-0 left-12 right-0 flex items-end gap-[2px]">
        {points.map((point, index) => (
          <div key={index} title={point.title} className="group flex h-full min-w-0 flex-1 items-end justify-center">
            <span
              className="w-full max-w-6 rounded-t-[4px] bg-accent/80 transition-colors group-hover:bg-accent-strong"
              style={{ height: point.value > 0 ? `max(2px, ${(point.value / max) * 100}%)` : 0 }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A 2px line with a light wash under it, on one scale; each point's column of the chart is its hover target. */
export function LineTrend({ points, format, label, color = "#2a78d6", height = 88 }: { points: TrendPoint[]; format: (value: number) => string; label: string; color?: string; height?: number }) {
  const max = niceCeiling(Math.max(...points.map((point) => point.value), 0));
  const step = points.length > 1 ? 100 / points.length : 100;
  const coordinates = points.map((point, index) => [step * (index + 0.5), 100 - (point.value / max) * 100] as const);
  const line = coordinates.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" ");
  const last = coordinates[coordinates.length - 1];
  return (
    <div role="img" aria-label={label} className="relative" style={{ height }}>
      <AxisTicks max={max} format={format} />
      <div className="absolute inset-y-0 left-12 right-0">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          {coordinates.length > 1 ? (
            <>
              <polygon points={`${coordinates[0][0]},100 ${line} ${last[0]},100`} fill={color} fillOpacity={0.1} />
              <polyline points={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
            </>
          ) : null}
        </svg>
        {last ? (
          <span
            className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface"
            style={{ left: `${last[0]}%`, top: `${last[1]}%`, backgroundColor: color }}
            aria-hidden="true"
          />
        ) : null}
        <div className="absolute inset-0 flex">
          {points.map((point, index) => (
            <span key={index} title={point.title} className="h-full min-w-0 flex-1 hover:bg-surface-alt/60" />
          ))}
        </div>
      </div>
    </div>
  );
}

/** The time axis under a trend: a handful of evenly spaced labels, aligned with the columns above. */
export function TimeAxis({ labels }: { labels: string[] }) {
  const count = labels.length;
  const every = Math.max(1, Math.ceil(count / 5));
  return (
    <div className="ml-12 flex text-[10px] text-muted" aria-hidden="true">
      {labels.map((label, index) => (
        <span key={index} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">
          {(count - 1 - index) % every === 0 ? label : ""}
        </span>
      ))}
    </div>
  );
}

export interface ShareSegment {
  key: string;
  share: number;
  color: string;
  title: string;
}

/** Part of a whole, as a ring: each segment a stroke of its own color, the total written in the middle. */
export function Donut({ segments, label, center, size = 128, thickness = 16 }: { segments: ShareSegment[]; label: string; center?: { value: string; hint?: string }; size?: number; thickness?: number }) {
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  const visible = segments.filter((segment) => segment.share > 0);
  const arcs = visible.reduce<Array<{ segment: ShareSegment; length: number; dashoffset: number }>>((acc, segment) => {
    const offset = acc.length ? acc[acc.length - 1].dashoffset - acc[acc.length - 1].length : 0;
    acc.push({ segment, length: segment.share * circumference, dashoffset: offset });
    return acc;
  }, []);
  return (
    <div role="img" aria-label={label} className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} className="-rotate-90" width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--color-surface-alt)" strokeWidth={thickness} />
        {arcs.map(({ segment, length, dashoffset }) => {
          return (
            <circle
              key={segment.key}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={segment.color}
              strokeWidth={thickness}
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={dashoffset}
              strokeLinecap={visible.length > 1 ? "butt" : "round"}
            >
              <title>{segment.title}</title>
            </circle>
          );
        })}
      </svg>
      {center ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-base font-semibold tabular-nums text-foreground">{center.value}</span>
          {center.hint ? <span className="text-[11px] text-muted-foreground">{center.hint}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** One horizontal bar against the largest of its list. */
export function MeterBar({ fraction, title }: { fraction: number; title: string }) {
  return (
    <div className="h-2 w-full rounded-full bg-accent-soft" title={title}>
      <div className="h-full rounded-full bg-accent" style={{ width: `${Math.max(fraction > 0 ? 2 : 0, fraction * 100)}%` }} />
    </div>
  );
}
