"use client";

import type { Value } from "platejs";
import { normalizeStaticValue } from "platejs";
import { Plate, usePlateEditor } from "platejs/react";
import { EditorKit } from "@/components/editor/editor-kit";
import { Editor, EditorContainer } from "@/components/ui/editor";
import { TooltipProvider } from "@/components/ui/tooltip";

const DEFAULT_BLOG_VALUE: Value = normalizeStaticValue([
  {
    type: "p",
    children: [{ text: "" }],
  },
]);

interface PlateEditorProps {
  initialValue?: Value;
  onChange?(value: Value): void;
  readOnly?: boolean;
}

export function PlateEditor({
  initialValue,
  onChange,
  readOnly = false,
}: PlateEditorProps) {
  const editor = usePlateEditor({
    plugins: EditorKit,
    value:
      initialValue && initialValue.length > 0
        ? initialValue
        : DEFAULT_BLOG_VALUE,
  });

  return (
    <TooltipProvider>
      <Plate
        editor={editor}
        readOnly={readOnly}
        onChange={({ value }) => {
          onChange?.(value);
        }}>
        <EditorContainer className="min-h-[420px] overflow-visible rounded-lg border bg-background shadow-xs sm:min-h-[540px]">
          <Editor
            variant="default"
            className="px-4 sm:px-10 md:px-16"
            placeholder="Start writing your post, or type / for commands..."
          />
        </EditorContainer>
      </Plate>
    </TooltipProvider>
  );
}
