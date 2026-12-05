"use client";

import { ChevronDownIcon, ListTreeIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";

interface MobileTableOfContentsProps {
  children: ReactNode;
}

export function MobileTableOfContents({
  children,
}: MobileTableOfContentsProps) {
  return (
    <Card size="sm" className="mb-6 gap-0 py-0 lg:hidden">
      <Collapsible>
        <CollapsibleTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              className="group/toc flex h-auto w-full items-center justify-between rounded-xl px-4 py-3 font-semibold"
            />
          }>
          <span className="flex items-center gap-2">
            <ListTreeIcon className="size-4" />
            On this page
          </span>
          <ChevronDownIcon className="size-4 text-muted-foreground transition-transform duration-200 group-data-panel-open/toc:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <Separator />
          <CardContent className="py-3">{children}</CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
