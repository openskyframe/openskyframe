// A small reader of the server's own markup, for tests in Node, which has no document: an element of the tree answers
// the few questions browser source asks of a page's element. It knows well-formed markup as the server writes it, and
// selectors of a tag, classes and attributes with descendants between them.

const voidElements = new Set(["area", "br", "col", "hr", "img", "input", "link", "meta", "wbr"]);
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
const decoded = (text: string) => text.replace(/&(\w+);/g, (written, name: string) => entities[name] ?? written);

export class MarkupElement {
  readonly children: (MarkupElement | string)[] = [];
  readonly tag: string;
  readonly attributes: Map<string, string>;

  constructor(tag: string, attributes: Map<string, string>) {
    this.tag = tag;
    this.attributes = attributes;
  }

  get textContent(): string {
    return this.children.map((child) => typeof child === "string" ? child : child.textContent).join("");
  }

  get className() { return this.attributes.get("class") ?? ""; }

  getAttribute(name: string) { return this.attributes.get(name) ?? null; }

  hasAttribute(name: string) { return this.attributes.has(name); }

  querySelectorAll(selector: string): MarkupElement[] {
    const steps = selector.trim().split(/\s+/);
    const found: MarkupElement[] = [];
    const visit = (element: MarkupElement, matched: number) => {
      for (const child of element.children) {
        if (typeof child === "string") continue;
        const last = matched === steps.length - 1;
        const matches = child.is(steps[matched]);
        if (matches && last) found.push(child);
        visit(child, matches && !last ? matched + 1 : matched);
      }
    };
    visit(this, 0);
    return found;
  }

  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }

  private is(step: string) {
    const parts = step.match(/^[a-z][a-z0-9]*|\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) ?? [];
    if (parts.join("") !== step) throw new Error(`The markup tree does not know the selector ${step}`);
    return parts.every((part) => {
      if (part.startsWith(".")) return this.className.split(/\s+/).includes(part.slice(1));
      const attribute = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
      if (attribute) return attribute[2] === undefined ? this.hasAttribute(attribute[1]) : this.getAttribute(attribute[1]) === attribute[2];
      return this.tag === part;
    });
  }
}

export function markupTree(markup: string) {
  const root = new MarkupElement("", new Map());
  const open = [root];
  const token = /<!--[\s\S]*?-->|<!doctype[^>]*>|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>|<\/([a-z][a-z0-9]*)>|<([a-z][a-z0-9]*)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*>|([^<]+)/gi;
  let read = 0;
  for (const match of markup.matchAll(token)) {
    if (match.index !== read) throw new Error(`Markup the tree does not know: ${markup.slice(read, match.index)}`);
    read += match[0].length;
    const [, , closed, opened, attributes, text] = match;
    if (text !== undefined) open[open.length - 1].children.push(decoded(text));
    else if (closed) {
      const element = open.pop();
      if (element?.tag !== closed) throw new Error(`</${closed}> closes <${element?.tag}>`);
    } else if (opened) {
      const element = new MarkupElement(opened, new Map([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)]
        .map(([, name, value = ""]) => [name, decoded(value)])));
      open[open.length - 1].children.push(element);
      if (!voidElements.has(opened)) open.push(element);
    }
  }
  if (read !== markup.length || open.length !== 1) throw new Error("The markup ends inside an element");
  return root;
}
