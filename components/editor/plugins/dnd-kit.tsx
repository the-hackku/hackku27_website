'use client';

import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';

import { DndPlugin } from '@platejs/dnd';
import { PlaceholderPlugin } from '@platejs/media/react';

import { BlockDraggable } from '@/components/ui/block-draggable';

export const DndKit = [
  DndPlugin.configure({
    options: {
      enableScroller: true,
      onDropFiles: ({ dragItem, editor, target }) => {
        const allowedFiles = Array.from(dragItem.files).filter(
          (file) =>
            file.type.startsWith('image/') || file.type.startsWith('audio/')
        );
        if (allowedFiles.length === 0) return;

        editor
          .getTransforms(PlaceholderPlugin)
          .insert.media(allowedFiles as unknown as FileList, {
            at: target,
            nextBlock: false,
          });
      },
    },
    render: {
      aboveNodes: BlockDraggable,
      aboveSlate: ({ children }) => (
        <DndProvider backend={HTML5Backend}>{children}</DndProvider>
      ),
    },
  }),
];
