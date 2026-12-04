"use client";

import { Copy } from "lucide-react";
import { toast } from "sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCardNumber } from "@/lib/card-number";
import { logger } from "@/lib/logger";

/** "#42" above the card title in the detail dialog. Click copies "#42". */
export function CardNumberButton({ number }: { number: number }) {
  if (!(number > 0)) return null;
  const label = formatCardNumber(number);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(label);
      toast.success(`Copied ${label}`);
    } catch (err) {
      logger.warn("Copy card number failed", { error: String(err) });
      toast.error("Couldn't copy the card number");
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={`Copy card number ${label}`}
          className="group mb-1 inline-flex items-center gap-1 rounded px-1 -ml-1 font-mono text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none"
        >
          {label}
          <Copy className="h-3 w-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
        </button>
      </TooltipTrigger>
      <TooltipContent>Copy {label}</TooltipContent>
    </Tooltip>
  );
}
