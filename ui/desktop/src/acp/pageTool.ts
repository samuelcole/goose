// A tool descriptor as a page or an MCP App fragment registers it with
// WebMCP's `document.modelContext.registerTool`. Shared by the web pane, MCP
// App fragments and the pages registry so they validate the same shape
// crossing from untrusted page content into the app.
import { z } from 'zod';

export const MAX_ANNOTATIONS_BYTES = 4 * 1024;

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

const annotationsSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => byteLength(value) <= MAX_ANNOTATIONS_BYTES, {
    message: `annotations must be at most ${MAX_ANNOTATIONS_BYTES} bytes`,
  });

export const pageToolSchema = z.object({
  name: z.string(),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  // The site's own claim about the tool. Validated and kept in the app, but
  // the pages server doesn't offer it to goose, whose approval policy trusts it.
  annotations: annotationsSchema.optional(),
});

export type PageToolDescriptor = z.infer<typeof pageToolSchema>;

export const pageToolsSchema = z.array(pageToolSchema).catch([]);
