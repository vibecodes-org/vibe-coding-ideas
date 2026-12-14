import type { SVGProps } from "react";

/** A plain paper plane, drawn for this app. Not Telegram's logo. */
export function TelegramPlane(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      <path d="M21 3 3 10.5l6 2.4L11.4 20l3.1-4.6L19 18z" />
      <path d="M9 12.9 21 3" />
    </svg>
  );
}
