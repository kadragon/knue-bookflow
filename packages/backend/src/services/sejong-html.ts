import type { DefaultTreeAdapterTypes } from 'parse5';

type Element = DefaultTreeAdapterTypes.Element;

export function attr(element: Element, name: string) {
  return element.attrs.find((a) => a.name === name)?.value;
}

export function children(node: DefaultTreeAdapterTypes.ParentNode) {
  return node.childNodes.filter(
    (child): child is Element => 'tagName' in child,
  );
}

export function* descendants(
  node: DefaultTreeAdapterTypes.ParentNode,
): Generator<Element> {
  for (const child of children(node)) {
    yield child;
    yield* descendants(child);
  }
}

export function text(node: DefaultTreeAdapterTypes.Node): string {
  if ('value' in node) return node.value;
  return 'childNodes' in node ? node.childNodes.map(text).join('') : '';
}

export function label(node: Element) {
  return text(node).replace(/\s+/g, ' ').trim();
}
