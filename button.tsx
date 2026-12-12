import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-sans text-sm font-semibold transition-[background-color,border-color,opacity,transform] duration-150 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal disabled:pointer-events-none disabled:opacity-50 active:opacity-80",
  {
    variants: {
      variant: {
        primary: "bg-copper text-copper-ink",
        ghost: "border border-line bg-transparent text-fg hover:border-teal",
        quiet: "bg-fg/5 text-fg hover:bg-fg/10",
        danger: "bg-transparent text-danger hover:bg-fg/10",
      },
      size: {
        sm: "h-10 px-3",
        md: "h-11 px-4",
        icon: "size-11",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "button";
  return <Comp className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}
