import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";

type Variant = "default" | "primary" | "ghost";

/** shadcn/ui-style Button (hand-built, same API/shape as shadcn Button). */
export function Button({ children, variant = "default", className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode; variant?: Variant }) {
  return (
    <button className={cn("btn", variant === "primary" && "btn-primary", variant === "ghost" && "btn-ghost", className)} {...props}>
      {children}
    </button>
  );
}
