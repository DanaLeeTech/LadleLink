/** Parse JSON from an AI reply, tolerating plain text, fenced JSON and surrounding prose. */
export function parseAiJson(text: string): unknown {
  let cleaned = text.trim();
  const fence = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) {
    cleaned = fence[1]!.trim();
  } else {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) cleaned = cleaned.slice(start, end + 1);
  }
  try {
    return JSON.parse(cleaned) as unknown;
  } catch {
    throw new Error("The AI reply was not valid JSON.");
  }
}
