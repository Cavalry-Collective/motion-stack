import { cn } from "@/lib/cn";

/**
 * The five-segment progress bar in the workflows table (design/app.css
 * `.mini-stepper`). It is a graphic, so it carries its own text alternative rather
 * than relying on the segments' colour.
 */
export type MiniStepperProps = {
  /** 1-based position, or null once every step is done. */
  current: number | null;
  total: number;
  /** Reads the position out — "Step 3 of 5, Train". */
  label: string;
  className?: string;
};

export function MiniStepper({ current, total, label, className }: MiniStepperProps) {
  return (
    <span role="img" aria-label={label} className={cn("flex gap-1", className)}>
      {Array.from({ length: total }, (_, index) => {
        const position = index + 1;
        const done = current === null || position < current;
        const isCurrent = current !== null && position === current;

        return (
          <i
            key={position}
            className={cn(
              "block h-1 w-4 rounded-round",
              done ? "bg-success" : isCurrent ? "bg-primary" : "bg-border",
            )}
          />
        );
      })}
    </span>
  );
}
