export interface CatStorySection {
  id: string;
  title: string;
  content: string;
  sortOrder: number;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value))
    return value
      .filter((item) => typeof item === "string")
      .join("\n")
      .trim();
  return "";
}

/** A present sections array is authoritative, including an empty one. */
export function readCatStorySections(
  storyJson: unknown,
  personality: string | null | undefined,
  breedingTrait?: string | null,
): CatStorySection[] {
  const story = record(storyJson);
  if (Array.isArray(story.sections)) {
    return story.sections
      .flatMap((value, index) => {
        const section = record(value);
        if (
          typeof section.id !== "string" ||
          typeof section.title !== "string" ||
          typeof section.content !== "string"
        )
          return [];
        return [
          {
            id: section.id,
            title: section.title,
            content: section.content,
            sortOrder:
              typeof section.sortOrder === "number" && Number.isFinite(section.sortOrder)
                ? section.sortOrder
                : index,
          },
        ];
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  const sections: CatStorySection[] = [];
  const seen = new Set<string>();
  function add(id: string, title: string, value: unknown) {
    const content = text(value);
    if (!content || seen.has(content)) return;
    seen.add(content);
    sections.push({ id, title, content, sortOrder: sections.length });
  }

  add("legacy-detail", "详细介绍", story.detail);
  add("legacy-breeding-trait", "特质介绍", breedingTrait);
  add("legacy-personality", "性格特点", story.personality);
  add("legacy-personality-summary", "性格介绍", personality);
  add("legacy-diet", "饮食习惯", story.diet);
  add("legacy-note", "主理人手记", story.note);
  if (Array.isArray(story.story))
    story.story.forEach((value, index) => add(`legacy-story-${index}`, "成长故事", value));
  return sections;
}
