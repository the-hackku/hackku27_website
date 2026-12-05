import type { Value } from "platejs";
import { createSlateEditor, normalizeStaticValue } from "platejs";
import { BaseEditorKit } from "@/components/editor/editor-base-kit";
import { EditorStatic } from "@/components/ui/editor-static";

interface BlogPostContentProps {
  content: unknown[];
}

export function BlogPostContent({ content }: BlogPostContentProps) {
  const safeValue =
    Array.isArray(content) && content.length > 0
      ? normalizeStaticValue(content as Value)
      : normalizeStaticValue([{ type: "p", children: [{ text: "" }] }]);

  const editor = createSlateEditor({
    plugins: BaseEditorKit,
    value: safeValue,
  });

  return (
    <EditorStatic
      editor={editor}
      variant="none"
      className="text-base leading-relaxed [&>*:first-child]:mt-0 [&>*:first-child]:pt-0"
    />
  );
}
