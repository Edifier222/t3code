import type { SVGProps } from "react";

/** The LazOS mark: an L with an amber dot. Uses currentColor for the L. */
export function LazosMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="30 20 70 80" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M46 30V90H84"
        fill="none"
        stroke="currentColor"
        strokeWidth="14"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* oxlint-disable-next-line shadcn/no-raw-colors -- brand color */}
      <circle cx="86" cy="42" r="8.5" fill="#f5a524" />
    </svg>
  );
}
