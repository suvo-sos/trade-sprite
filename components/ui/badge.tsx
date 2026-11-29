import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

type Variant = "default" | "accent" | "success" | "danger" | "warning";

/** shadcn/ui-style Badge (hand-built, same API/shape as shadcn Badge). */
export function Badge({ children, variant = "default", className }: { children: ReactNode; variant?: Variant; className?: string }) {
  return (
    <span className={cn("badge", variant === "accent" && "badge-accent", variant === "success" && "badge-success", variant === "danger" && "badge-danger", variant === "warning" && "badge-warning", className)}>
      {children}
    </span>
  );
}
