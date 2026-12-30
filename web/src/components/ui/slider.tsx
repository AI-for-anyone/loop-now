import * as React from "react"
import { cn } from "@/lib/utils"

// A slider from 0 to 1 in the colors of the skin: the way behind the knob is filled.
function Slider({ value, className, style, ...props }: Omit<React.ComponentProps<"input">, "type" | "min" | "max" | "value"> & { value: number }) {
  return (
    <input
      type="range"
      data-slot="slider"
      min={0}
      max={1}
      step={0.01}
      value={value}
      style={{ "--filled": `${value * 100}%`, ...style } as React.CSSProperties}
      className={cn(
        "h-6 min-w-0 cursor-pointer appearance-none bg-transparent outline-none",
        "[&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(to_right,var(--cta-bg)_var(--filled),var(--ring-rest)_var(--filled))]",
        "[&::-webkit-slider-thumb]:-mt-[5px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-solid [&::-webkit-slider-thumb]:border-cta-bg [&::-webkit-slider-thumb]:bg-surface-elevated focus-visible:[&::-webkit-slider-thumb]:shadow-focus",
        "[&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-[linear-gradient(to_right,var(--cta-bg)_var(--filled),var(--ring-rest)_var(--filled))]",
        "[&::-moz-range-thumb]:box-border [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-solid [&::-moz-range-thumb]:border-cta-bg [&::-moz-range-thumb]:bg-surface-elevated focus-visible:[&::-moz-range-thumb]:shadow-focus",
        "focus-visible:shadow-none",
        className
      )}
      {...props}
    />
  )
}

export { Slider }
