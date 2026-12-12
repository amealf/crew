import { useId, type SVGProps } from "react";

export function CrewMark(props: SVGProps<SVGSVGElement>) {
  const maskId = useId();
  return (
    <svg
      viewBox="0 0 256 256"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      {...props}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse">
          <rect width="256" height="256" fill="#ffffff" />
          <path
            d="M 104 104 L 152 152"
            stroke="#000000"
            strokeWidth="42"
            strokeLinecap="butt"
            fill="none"
          />
        </mask>
      </defs>
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M 94.77 94.77 L 161.23 161.23 A 47 47 0 1 0 161.23 94.77 L 94.77 161.23 A 47 47 0 1 1 94.77 94.77 Z"
          stroke="currentColor"
          strokeOpacity="0.52"
          strokeWidth="19"
          mask={`url(#${maskId})`}
        />
        <path
          d="M 94.77 94.77 L 161.23 161.23 A 47 47 0 1 0 161.23 94.77"
          stroke="currentColor"
          strokeWidth="19"
        />
      </g>
    </svg>
  );
}
