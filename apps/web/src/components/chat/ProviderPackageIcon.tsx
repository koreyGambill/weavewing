import { useId, type SVGProps } from "react";

import type { ProviderIcon } from "@weave/provider-core/client";

export function ProviderPackageIcon({
  icon,
  className,
  ...props
}: { readonly icon: ProviderIcon } & SVGProps<SVGSVGElement>) {
  const gradientId = useId();
  return (
    <svg
      {...props}
      viewBox={icon.viewBox}
      fill="none"
      data-provider-package-icon
      className={className}
      style={{ fill: `light-dark(${icon.fill.light}, ${icon.fill.dark})` }}
    >
      {icon.paths.some((path) => path.gradient) ? (
        <defs>
          {icon.paths.map((path, index) =>
            path.gradient ? (
              <linearGradient
                key={path.d}
                id={`${gradientId}-${index}`}
                x1={path.gradient.x1}
                y1={path.gradient.y1}
                x2={path.gradient.x2}
                y2={path.gradient.y2}
                gradientUnits="userSpaceOnUse"
              >
                {path.gradient.stops.map((stop) => (
                  <stop key={stop.offset} offset={stop.offset} stopColor={stop.color} />
                ))}
              </linearGradient>
            ) : null,
          )}
        </defs>
      ) : null}
      {icon.paths.map((path, index) => (
        <path
          key={path.d}
          d={path.d}
          fillRule={path.fillRule}
          fill={path.gradient ? `url(#${gradientId}-${index})` : undefined}
          data-icon-detail={path.fill ? true : undefined}
          style={
            path.fill ? { fill: `light-dark(${path.fill.light}, ${path.fill.dark})` } : undefined
          }
        />
      ))}
    </svg>
  );
}
