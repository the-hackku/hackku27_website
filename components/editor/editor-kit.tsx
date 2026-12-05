"use client";

import emojiMartData from "@emoji-mart/data";
import { LineHeightPlugin, TextAlignPlugin } from "@platejs/basic-styles/react";
import { CalloutPlugin } from "@platejs/callout/react";
import {
  CodeBlockPlugin,
  CodeLinePlugin,
  CodeSyntaxPlugin,
} from "@platejs/code-block/react";
import { CodeDrawingPlugin } from "@platejs/code-drawing/react";
import { DatePlugin } from "@platejs/date/react";
import { EmojiInputPlugin, EmojiPlugin } from "@platejs/emoji/react";
import {
  FootnoteDefinitionPlugin,
  FootnoteReferencePlugin,
} from "@platejs/footnote/react";
import { ColumnItemPlugin, ColumnPlugin } from "@platejs/layout/react";
import { EquationPlugin, InlineEquationPlugin } from "@platejs/math/react";
import { BlockSelectionPlugin } from "@platejs/selection/react";
import { TocPlugin } from "@platejs/toc/react";
import { TogglePlugin } from "@platejs/toggle/react";
import { all, createLowlight } from "lowlight";
import { KEYS, TrailingBlockPlugin } from "platejs";
import { CalloutElement } from "@/components/ui/callout-node";
import {
  CodeBlockElement,
  CodeLineElement,
  CodeSyntaxLeaf,
} from "@/components/ui/code-block-node";
import { CodeDrawingElement } from "@/components/ui/code-drawing-node";
import { ColumnElement, ColumnGroupElement } from "@/components/ui/column-node";
import { DateElement } from "@/components/ui/date-node";
import { EmojiInputElement } from "@/components/ui/emoji-node";
import {
  EquationElement,
  InlineEquationElement,
} from "@/components/ui/equation-node";
import {
  FootnoteDefinitionElement,
  FootnoteReferenceElement,
} from "@/components/ui/footnote-node";
import { TocElement } from "@/components/ui/toc-node";
import { ToggleElement } from "@/components/ui/toggle-node";
import { AutoformatKit } from "./plugins/autoformat-kit";
import { BasicBlocksKit } from "./plugins/basic-blocks-kit";
import { BasicMarksKit } from "./plugins/basic-marks-kit";
import { DndKit } from "./plugins/dnd-kit";
import { FixedToolbarKit } from "./plugins/fixed-toolbar-kit";
import { FloatingToolbarKit } from "./plugins/floating-toolbar-kit";
import { IndentKit } from "./plugins/indent-kit";
import { LinkKit } from "./plugins/link-kit";
import { ListKit } from "./plugins/list-kit";
import { MarkdownKit } from "./plugins/markdown-kit";
import { MediaKit } from "./plugins/media-kit";
import { SlashKit } from "./plugins/slash-kit";
import { TableKit } from "./plugins/table-kit";

const lowlight = createLowlight(all);

export const EditorKit = [
  ...BasicBlocksKit,
  CodeBlockPlugin.configure({
    node: { component: CodeBlockElement },
    options: { lowlight },
    shortcuts: { toggle: { keys: "mod+alt+8" } },
  }),
  CodeLinePlugin.withComponent(CodeLineElement),
  CodeSyntaxPlugin.withComponent(CodeSyntaxLeaf),
  CodeDrawingPlugin.withComponent(CodeDrawingElement),
  ...TableKit,
  TogglePlugin.withComponent(ToggleElement),
  TocPlugin.configure({
    options: {
      topOffset: 80,
    },
  }).withComponent(TocElement),
  ...MediaKit,
  CalloutPlugin.withComponent(CalloutElement),
  ColumnPlugin.withComponent(ColumnGroupElement),
  ColumnItemPlugin.withComponent(ColumnElement),
  EquationPlugin.withComponent(EquationElement),
  InlineEquationPlugin.withComponent(InlineEquationElement),
  DatePlugin.withComponent(DateElement),
  ...LinkKit,
  ...BasicMarksKit,
  ...ListKit,
  ...IndentKit,
  TextAlignPlugin.configure({
    inject: {
      nodeProps: {
        defaultNodeValue: "start",
        nodeKey: "align",
        styleKey: "textAlign",
        validNodeValues: ["start", "left", "center", "right", "justify"],
      },
      targetPlugins: [...KEYS.heading, KEYS.p, KEYS.img, KEYS.mediaEmbed],
    },
  }),
  LineHeightPlugin.configure({
    inject: {
      nodeProps: {
        defaultNodeValue: 1.5,
        validNodeValues: [1, 1.2, 1.5, 2, 3],
      },
      targetPlugins: [...KEYS.heading, KEYS.p],
    },
  }),
  EmojiPlugin.configure({
    options: { data: emojiMartData as never },
  }),
  EmojiInputPlugin.withComponent(EmojiInputElement),
  FootnoteReferencePlugin.withComponent(FootnoteReferenceElement),
  FootnoteDefinitionPlugin.withComponent(FootnoteDefinitionElement),
  BlockSelectionPlugin.configure({
    options: {
      enableContextMenu: true,
    },
  }),
  ...AutoformatKit,
  ...DndKit,
  ...SlashKit,
  ...MarkdownKit,
  TrailingBlockPlugin,
  ...FixedToolbarKit,
  ...FloatingToolbarKit,
];
