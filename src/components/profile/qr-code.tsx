"use client";

import { useMemo } from "react";
import { encode } from "uqr";

/** A scan code drawn in the browser from the link. The link never goes to an outside service. */
export function QrCode({ value, className, label }: { value: string; className?: string; label: string }) {
  const cells = useMemo(() => encode(value, { border: 2, ecc: "M" }).data, [value]);
  const n = cells.length;
  const path = useMemo(() => {
    let d = "";
    cells.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x} ${y}h1v1h-1z`; }));
    return d;
  }, [cells]);
  return (
    <svg viewBox={`0 0 ${n} ${n}`} className={className} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
