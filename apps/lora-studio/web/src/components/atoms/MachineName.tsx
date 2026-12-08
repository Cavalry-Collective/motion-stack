import { Fragment } from "react";

import { cn } from "@/lib/cn";

/**
 * An id, repo or download address in mono. It wraps where a reader expects: after a
 * slash first, then at a dash, and mid-word only when one part is wider than the line.
 * "stabilityai/stable-diffusion-xl-base-1.0" never splits as "stabilitya / i".
 */
export function MachineName({ value, className }: { value: string; className?: string }) {
  const parts = value.split("/");
  return (
    <span className={cn("font-mono [overflow-wrap:anywhere]", className)}>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? (
            <>
              /<wbr />
            </>
          ) : null}
          {part}
        </Fragment>
      ))}
    </span>
  );
}
