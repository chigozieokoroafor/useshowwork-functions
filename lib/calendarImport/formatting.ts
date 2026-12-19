import { formatGeneratedCaption } from "@/lib/content/captionStyle";
import type { ImportRow } from "./mapping";

const proseFields = ["caption", "contentIdea", "hook", "script", "cta", "notes"] as const;
const hashtag = /(?<![^\s,;([{])#([\p{L}\p{N}\p{M}_]*[\p{L}_][\p{L}\p{N}\p{M}_]*)/gu;

export function formatImportedRow<T extends ImportRow>(row: T): T {
  const tags = new Map<string, string>();
  function addTag(tag: string) {
    const key = tag.normalize("NFKC").toLowerCase();
    if (!tags.has(key)) tags.set(key, tag);
  }
  function addTagList(value: string) {
    for (const word of value.replace(/^hashtags?\s*:\s*/i, "").split(/[\s,;]+/)) {
      const tag = word.match(/^#?([\p{L}\p{N}\p{M}_]+)[.!?,;]*$/u)?.[1];
      if (tag && /[\p{L}_]/u.test(tag)) addTag(`#${tag}`);
    }
  }
  addTagList(row.hashtags);
  function formatText(value: string) {
    return formatGeneratedCaption(formatGeneratedCaption(value).split("\n").flatMap(line => {
      let foundTag = false;
      const prose = line.replace(hashtag, tag => {
        foundTag = true;
        addTag(tag);
        return "";
      });
      if (foundTag && /^(?:\s|[-–—,:;.•]|hashtags?\b)*$/i.test(prose)) return [];
      return [foundTag ? prose.replace(/\s+hashtags?\s*:\s*$/i, "").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+(?=[,.;!?])/g, "").trimEnd() : prose];
    }).join("\n"));
  }
  const prose = Object.fromEntries(proseFields.map(field => [field, formatText(row[field])]));
  const customFields = row.customFields.flatMap(field => {
    if (typeof field?.value !== "string" || typeof field.label !== "string") return [field];
    if (/^\s*hash[\s-]*tags?\s*$/i.test(field.label)) {
      addTagList(field.value);
      return [];
    }
    const value = formatText(field.value);
    return value ? [{ ...field, value }] : [];
  });
  return { ...row, ...prose, customFields, hashtags: [...tags.values()].join(" ") };
}
