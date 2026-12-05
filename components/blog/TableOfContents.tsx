import { ListTreeIcon } from "lucide-react";

interface FlatHeading {
  id: string;
  text: string;
  level: number;
}

interface TocNode extends FlatHeading {
  children: TocNode[];
}

function buildHeadingTree(headings: FlatHeading[]): TocNode[] {
  const root: TocNode[] = [];
  const stack: TocNode[] = [];

  for (const heading of headings) {
    const node: TocNode = { ...heading, children: [] };

    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) {
      stack.pop();
    }

    if (stack.length === 0) {
      root.push(node);
    } else {
      stack[stack.length - 1].children.push(node);
    }

    stack.push(node);
  }

  return root;
}

function TocBranch({ nodes, depth = 0 }: { nodes: TocNode[]; depth?: number }) {
  if (nodes.length === 0) {
    return null;
  }

  return (
    <ul
      className={
        depth === 0
          ? "flex flex-col gap-1.5 text-sm"
          : "mt-1.5 flex flex-col gap-1.5 border-border border-l pl-3 text-sm"
      }>
      {nodes.map((node) => (
        <li key={node.id} className="min-w-0">
          <a
            href={`#${node.id}`}
            className="block truncate py-0.5 text-muted-foreground transition-colors hover:text-foreground"
            title={node.text}>
            {node.text}
          </a>
          {node.children.length > 0 ? (
            <TocBranch nodes={node.children} depth={depth + 1} />
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function TableOfContents({ headings }: { headings: FlatHeading[] }) {
  if (headings.length === 0) {
    return null;
  }

  const tree = buildHeadingTree(headings);

  return (
    <nav aria-label="Table of contents" className="flex flex-col gap-3">
      <div className="flex items-center gap-2 font-semibold text-foreground text-xs uppercase tracking-wider">
        <ListTreeIcon className="size-3.5" />
        On this page
      </div>
      <TocBranch nodes={tree} />
    </nav>
  );
}
