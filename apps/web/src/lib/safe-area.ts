export function hasViewportFitCover(metaContent: string | null | undefined): boolean {
  return /(?:^|[\s,;])viewport-fit\s*=\s*cover(?=$|[\s,;])/i.test(metaContent ?? "");
}
