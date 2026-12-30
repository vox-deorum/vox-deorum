/** Browser-safe validation of rendering choices authored on built-in designs. */
import { z } from "zod";
import { isRecord } from "../../utils/guards.js";
import { newspaperLayoutVariantSchema } from "../contracts/issue.js";
import { readBuiltInDesignDocuments } from "../design-assets-source.js";

/** Rendering choices a built-in design can make on top of its presentation tokens. */
export const designRenderingSchema = z
  .strictObject({
    /** Mark every headline with its most specific topic. */
    headlineTopicMark: z.literal(true).optional(),
    /** Close every story with a drawing of its most specific topic, beside the votes. */
    footerTopicMark: z.literal(true).optional(),
    /** Identify posts by category account and show a turn on each one. */
    accountTimeline: z.literal(true).optional(),
    /** Add a numbered front and present individual reports as pages in the reader. */
    reportPages: z.literal(true).optional(),
    /** Place the observation turn by the headline, in a dated box, or beside the votes. */
    storyTurn: z
      .enum(["date-box", "docket", "dateline", "before-headline", "before-entry", "after-headline", "footer"])
      .optional(),
    /** Give each story separate heading and account cells. */
    registerEntries: z
      .strictObject({
        /** Page layouts whose stories become register entries. */
        pageLayouts: z.array(newspaperLayoutVariantSchema).optional(),
        /** Turn only briefs into register entries. */
        briefsOnly: z.literal(true).optional(),
      })
      .optional(),
    /** Wrap a brief's headline block in its own cell. */
    briefHeadingCell: z.literal(true).optional(),
    /** Show an analysis lead's evidence before its account. */
    evidenceFirst: z.literal(true).optional(),
    /** Print comparable percentages as repeated units, scaled bars, or a dot plot. */
    evidenceMarks: z.enum(["crates", "bars", "dots"]).optional(),
    /** Give a lead story the cover image treatment. */
    leadCover: z.enum(["image-first", "side-panel"]).optional(),
    /** Print a cutoff or edition, optionally alongside a numbered contents box. */
    mastheadImprint: z.enum(["issue", "edition", "returns"]).optional(),
    /** Print the edition number a second time in another language's numerals, after a label in that language. */
    localizedEdition: z.strictObject({
      label: z.string().min(1),
      /** Locale whose numerals are used, such as "ar-EG". */
      language: z.string().min(1),
    }).optional(),
    /** Print the issue date alongside the section tabs or as part of the title. */
    mastheadDate: z.enum(["register", "title"]).optional(),
    /** Use the ornament as lettering for a specific title, with an imprint in the date register. */
    mastheadNameplate: z.strictObject({
      title: z.string().min(1),
      /** Localized text depicted by the ornament when it differs from the catalogue title. */
      lettering: z.string().min(1).optional(),
      language: z.string().min(1),
      runningTitle: z.string().min(1).optional(),
      gloss: z.string().min(1).optional(),
    }).optional(),
    /** Place the masthead ornament inside the title before the given words. */
    titleOrnamentBefore: z.string().min(1).optional(),
    /** Use the next section's label as the catchword at the foot of the page. */
    sectionCatchword: z.literal(true).optional(),
    /** Add the filing box and individual fields of a received cablegram. */
    dispatchFields: z.literal(true).optional(),
    /** Print the front page's headlines above the nameplate. */
    frontPageBanner: z.literal(true).optional(),
    /** Print a short label in the source tradition's language with an English gloss. */
    mastheadLegend: z.strictObject({
      label: z.string().min(1),
      language: z.string().min(1),
      gloss: z.string().min(1),
      /** Override placement in the register when it holds the issue date. */
      placement: z.literal("masthead").optional(),
    }).optional(),
    /** Sort a page by the recorded observation turn. */
    storyOrder: z.literal("observed-turn").optional(),
    /** Split the front into two index stacks. */
    frontStacks: z.literal(true).optional(),
    /** Group briefs onto shared bound leaves or film strips, or put the first story on a magazine cover. */
    storyGrouping: z.enum(["leaves", "film-strips", "cover"]).optional(),
    /** Print each story as a phone story card, with its place in the section, topic, turn, and sticker. */
    storyCards: z.literal(true).optional(),
    /** Stand a drawn scene for its topic beside every story. */
    storyScenes: z.literal(true).optional(),
    /** Set each page's first story as a poster headline and deck, sized to end level with the stories beside it. */
    steppedOpener: z.literal(true).optional(),
    /** Draw a decorative overlay around the publication. */
    overlay: z.enum(["cotton-cords", "serpent-stone", "tanned-hide", "bark-cloth"]).optional(),
  });

/** Rendering choices authored on a built-in design. */
export type DesignRendering = z.infer<typeof designRenderingSchema>;

/** Build the rendering choices declared by the built-in designs, rejecting invalid blocks. */
export function normalizeDesignRendering(
  documents: readonly unknown[],
): Map<string, DesignRendering> {
  const renderings = new Map<string, DesignRendering>();
  for (const document of documents) {
    if (!Array.isArray(document))
      throw new Error("Every built-in newspaper design file must hold an array of designs.");
    for (const design of document) {
      if (!isRecord(design))
        throw new Error("Every built-in newspaper design entry must be an object.");
      const rendering = design.rendering;
      if (rendering === undefined) continue;
      const designId = typeof design.id === "string" && design.id.length > 0
        ? design.id
        : "(unknown design)";
      const parsed = designRenderingSchema.safeParse(rendering);
      if (!parsed.success) throw new Error(`Design "${designId}" has an invalid rendering block.`);
      renderings.set(designId, parsed.data);
    }
  }
  return renderings;
}

let renderingRegistry: ReadonlyMap<string, DesignRendering> | undefined;

/** Load authored rendering choices on first use so a bad design cannot break server startup. */
function getRenderingRegistry(): ReadonlyMap<string, DesignRendering> {
  return renderingRegistry ??= normalizeDesignRendering(readBuiltInDesignDocuments());
}

/** Return the rendering choices authored on a design, or an empty block for an unknown id. */
export function getDesignRendering(designId: string): DesignRendering {
  return getRenderingRegistry().get(designId) ?? {};
}
