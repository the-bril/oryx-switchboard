"use client";

import { useId } from "react";

export function OryxLogo({ className = "h-8 w-8" }: { className?: string }) {
  const uid = useId().replace(/:/g, "");
  const bgId = `oryxBg-${uid}`;
  const hornId = `oryxHorn-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E2028" />
          <stop offset="100%" stopColor="#111216" />
        </linearGradient>
        <linearGradient id={hornId} x1="16" y1="12" x2="48" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6EE7B7" />
          <stop offset="55%" stopColor="#34D399" />
          <stop offset="100%" stopColor="#E4ECEA" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="16" fill={`url(#${bgId})`} />
      <rect
        x="2.75"
        y="2.75"
        width="58.5"
        height="58.5"
        rx="15.25"
        stroke="#ffffff"
        strokeOpacity="0.14"
        strokeWidth="1.5"
      />
      <path
        d="M27 31C23 24 20 17 17 12C22 15 26.5 20.5 30 27.5"
        stroke={`url(#${hornId})`}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M37 31C41 24 44 17 47 12C42 15 37.5 20.5 34 27.5"
        stroke={`url(#${hornId})`}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M23 30L32 25L41 30L36.5 46L32 51L27.5 46L23 30Z" fill="#FAFAFA" />
      <path d="M32 25V46" stroke="#16171B" strokeWidth="2" strokeLinecap="round" />
      <circle cx="17" cy="12" r="2.6" fill="#34D399" />
      <circle cx="47" cy="12" r="2.6" fill="#34D399" />
      <circle cx="32" cy="34" r="2.3" fill="#10B981" />
    </svg>
  );
}
