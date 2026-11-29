import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../lib/utils";

/** shadcn/ui-style Card (hand-built, same API/shape as shadcn Card). */
export function Card({ children, className, flat, style }: { children: ReactNode; className?: string; flat?: boolean; style?: CSSProperties }) {
  return <div className={cn("card", flat && "card-flat", className)} style={style}>{children}</div>;
}
export function CardHeader({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("card-head", className)}>{children}</div>;
}
export function CardTitle({ children }: { children: ReactNode }) {
  return <h3>{children}</h3>;
}
