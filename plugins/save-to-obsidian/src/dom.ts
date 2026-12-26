export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = `lh-obsidian-${className}`;
  if (text) node.textContent = text;
  return node;
}

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
