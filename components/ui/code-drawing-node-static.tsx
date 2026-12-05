import type { CodeDrawingType, TCodeDrawingElement } from "@platejs/code-drawing";
import { VIEW_MODE } from "@platejs/code-drawing";
import dynamic from "next/dynamic";
import type { SlateElementProps } from "platejs/static";
import { SlateElement } from "platejs/static";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const DiagramRenderer = dynamic(
  () =>
    import("@/components/blog/DiagramRenderer").then(
      (mod) => mod.DiagramRenderer,
    ),
  {
    loading: () => (
      <div className="flex min-h-32 items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner />
        <span>Loading diagram...</span>
      </div>
    ),
  },
);

export function CodeDrawingElementStatic({
  children,
  ...props
}: SlateElementProps<TCodeDrawingElement>) {
  const code = (props.element.data?.code as string) || "";
  const drawingType =
    (props.element.data?.drawingType as CodeDrawingType) || "Mermaid";
  const drawingMode = props.element.data?.drawingMode || VIEW_MODE.Both;

  const showCode =
    drawingMode === VIEW_MODE.Both || drawingMode === VIEW_MODE.Code;
  const showImage =
    drawingMode === VIEW_MODE.Both || drawingMode === VIEW_MODE.Image;

  return (
    <SlateElement className="my-4 flex w-full items-stretch" {...props}>
      <div
        className={cn(
          "flex w-full flex-col gap-3 rounded-lg border bg-card p-4 md:flex-row",
        )}
      >
        {showCode && (
          <div className="relative min-w-0 flex-1 rounded-md bg-muted/50 p-4">
            <pre className="m-0 overflow-x-auto font-mono text-sm leading-normal [tab-size:2]">
              <code className="block w-full">
                {code || "No diagram code provided."}
              </code>
            </pre>
          </div>
        )}
        {showImage && (
          <div className="relative flex min-w-0 flex-1 items-center justify-center rounded-md bg-muted/20 p-4">
            <DiagramRenderer code={code} drawingType={drawingType} />
          </div>
        )}
      </div>
      {children}
    </SlateElement>
  );
}
