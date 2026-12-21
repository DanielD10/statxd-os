"use client";

import { useEffect, useId, useRef, useState } from "react";

type Point = { day: string; value: number };

const H = 170;
const PAD = { l: 44, r: 12, t: 12, b: 24 };
const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const short = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

/** A nice round top for the axis: 1, 2 or 5 times a power of ten. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v) ?? 10 * p) as number;
}

/**
 * One measure over the days, as a single 2px line on a quiet grid. Hovering
 * (or moving with the arrow keys) puts a crosshair on a day and reads it out.
 */
export function Trend({ points, unit, label, idle }: { points: Point[]; unit: string; label: string; idle?: string }) {
  const [at, setAt] = useState<number | null>(null);
  // Drawn at the width it's shown at, so the axis type stays its real size.
  const [W, setW] = useState(640);
  const box = useRef<HTMLElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const id = useId();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (!points.length) return <p className="empty">No readings in this period.</p>;
  const max = niceMax(Math.max(...points.map((p) => p.value)) * 1.05);
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const y = (v: number) => PAD.t + ih - (v / max) * ih;
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const ticks = [0, max / 2, max];
  const labels = points.length > 1 ? [0, Math.floor((points.length - 1) / 2), points.length - 1] : [0];
  const pick = (clientX: number) => {
    const r = svg.current?.getBoundingClientRect();
    if (!r) return;
    const px = ((clientX - r.left) / r.width) * W;
    const i = Math.round(((px - PAD.l) / iw) * (points.length - 1));
    setAt(Math.max(0, Math.min(points.length - 1, i)));
  };
  const p = at === null ? null : points[at];

  return (
    <figure className="trend" ref={box}>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={`${id}-t`}
        tabIndex={0}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerLeave={() => setAt(null)}
        onFocus={() => setAt(points.length - 1)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setAt((a) => Math.max(0, (a ?? points.length) - 1));
          if (e.key === "ArrowRight") setAt((a) => Math.min(points.length - 1, (a ?? -1) + 1));
        }}
      >
        <title id={`${id}-t`}>{`${label}, ${short(points[0].day)} to ${short(points[points.length - 1].day)}`}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="trend-grid" />
            <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="trend-axis">
              {fmt.format(t)}
            </text>
          </g>
        ))}
        {labels.map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"} className="trend-axis">
            {short(points[i].day)}
          </text>
        ))}
        <path d={path} className="trend-line" />
        {p ? (
          <g>
            <line x1={x(at!)} x2={x(at!)} y1={PAD.t} y2={PAD.t + ih} className="trend-cross" />
            <circle cx={x(at!)} cy={y(p.value)} r={4.5} className="trend-dot" />
          </g>
        ) : null}
        <rect x={PAD.l} y={PAD.t} width={iw} height={ih} fill="transparent" />
      </svg>
      <figcaption className="trend-read" aria-live="polite">
        {p ? (
          <>
            <strong>
              {fmt.format(p.value)} {unit}
            </strong>{" "}
            on {short(p.day)}
          </>
        ) : (
          <span className="quiet">{idle ?? "Point at the line to read a day"}</span>
        )}
      </figcaption>
    </figure>
  );
}
