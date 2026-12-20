"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from "react";

interface DialogStackContextValue {
  stack: string[];
  push(id: string): void;
  remove(id: string): void;
}

const DialogStackContext = createContext<DialogStackContextValue | null>(null);

export function DialogStackProvider({ children }: { children: ReactNode }) {
  const [stack, setStack] = useState<string[]>([]);

  const push = useCallback((id: string) => {
    setStack((prev) => (prev.includes(id) ? prev : [...prev, id]));
  }, []);

  const remove = useCallback((id: string) => {
    setStack((prev) => prev.filter((item) => item !== id));
  }, []);

  const value = useMemo(() => ({ stack, push, remove }), [stack, push, remove]);

  return (
    <DialogStackContext.Provider value={value}>
      {children}
    </DialogStackContext.Provider>
  );
}

/**
 * Registers an open dialog/overlay on the global dialog stack and returns
 * whether this dialog is currently the topmost (visible) one.
 * When a newer dialog opens on top, previous dialogs hide without unmounting
 * so closing/canceling the top dialog restores the previous one cleanly.
 */
// biome-ignore lint/style/useComponentExportOnlyModules: needs the context to modify the dialog stack
export function useDialogStackItem(active: boolean): boolean {
  const ctx = useContext(DialogStackContext);
  const id = useId();
  const push = ctx?.push;
  const remove = ctx?.remove;

  useEffect(() => {
    if (!(active && push && remove)) {
      return;
    }
    push(id);
    return () => {
      remove(id);
    };
  }, [active, id, push, remove]);

  if (!(ctx && active)) {
    return true;
  }

  if (ctx.stack.length === 0) {
    return true;
  }

  return ctx.stack[ctx.stack.length - 1] === id;
}
