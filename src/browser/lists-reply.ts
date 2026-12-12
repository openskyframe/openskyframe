// The lists reply: the second small reply of the wall display, beside the snapshot reply, which an open index or
// list page asks for to learn whether what it shows has changed, and to ask again for what it shows around a draft
// when the server answers again after it was lost. The snapshot reply stays about the calendar alone.
// Browser source (ADR-0013); the server builds the reply to this type, and the connection module reads it.

/**
 * What the index or a list's page shows now. `revision` is a list's own revision for its page, and for the index one
 * drawn from every list's name and count of unchecked items: a page rendered at another revision is out of date.
 * Asked for with the content parameter, `content` is what the page shows of the lists: the tab's title, and each
 * part of the page by its name, as the content the server renders for that part.
 * A list that is not there is answered with status 404 and no reply.
 */
export type ListsReply = { revision: string; content?: ListsContent };

export type ListsContent = { title: string; parts: Record<string, string> };

/**
 * What a form about a list says once the list is gone: a list's page that finds it gone, and the rename and item
 * forms, whose change reply says so when they were sent about a list that was deleted.
 */
export const listNoLongerAvailable = "List no longer available.";

function isRecordOfStrings(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null && Object.values(value).every((part) => typeof part === "string");
}

/** Reads the body of a lists reply. Undefined when it is not the declared shape. */
export function readListsReply(body: string): ListsReply | undefined {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof reply !== "object" || reply === null) return undefined;
  const { revision, content } = reply as Record<string, unknown>;
  if (typeof revision !== "string") return undefined;
  if (content === undefined) return { revision };
  if (typeof content !== "object" || content === null) return undefined;
  const { title, parts } = content as Record<string, unknown>;
  return typeof title === "string" && isRecordOfStrings(parts) ? { revision, content: { title, parts } } : undefined;
}
