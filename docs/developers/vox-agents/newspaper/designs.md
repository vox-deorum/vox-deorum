# Newspaper designs

This page is for a developer or designer who studies, adds, renders, or changes a stock newspaper design. A design supplies the layout, type, colors, and ornaments for the reader and game export, and each stock design declares when it can run.

Work moves through four stages: study a format, add or change its entry and markup, add rendering options and assets, then check which design runs. An audit or replay gap sends the work back to study.

```mermaid
flowchart TD
    S["Study a design<br/>references, first study, review"] --> A["Add or change a design<br/>entry, family, markup"]
    A --> R["Rendering options and assets<br/>extra markup, artwork, screenshots"]
    R --> W["Which design runs<br/>layouts, eligibility, weights"]
    W -->|coverage gap| S
```

| Task | Section |
| --- | --- |
| Study a format and review its first rendering | [Study a design](#study-a-design) |
| Capture a stock layout screenshot | [Capture design screenshots](#capture-design-screenshots) |
| Apply the rules for paper, type, ornaments, and controls | [Design guidelines](#design-guidelines) |
| Add a format or change an existing one | [Add or change a design](#add-or-change-a-design) |
| Add or rearrange reader markup | [Rendering options](#rendering-options) |
| Find a design's family and catalogue entry | [Families and designs](#families-and-designs) |
| Check which format an edition can draw | [Which design runs](#which-design-runs) |
| Audit coverage by civilization and era | [Audit coverage by civilization and era](#audit-coverage-by-civilization-and-era) |
| Register an image or ornament | [Design assets](#design-assets) |
| Read references and reuse terms | [Design decisions](#design-decisions) |
| Check width, tokens, and export rules | [Rendering constraints](#rendering-constraints) |

A design entry carries a label, an ID, and a title.

| Field | Rule | Example |
| --- | --- | --- |
| `label` | Names the format that readers see. Leave real-world proper names out. | **Steam-Press Broadsheet** |
| `id` | Stable kebab-case name used by overlays and archived issues. | `steam-press-broadsheet` |
| `title` | Fallback masthead. Use a title that fits the format without naming a real place or publication. | *The Morning Ledger* |
| `civilizationTitles` | Optional titles that can use the receiver's recorded civilization or capital. Use `"*"` to offer the same pattern to any civilization. | `The {{terms.capital}} Wonder Sheet` |

## Study a design

1. **Find three useful references.** Give GPT-6-Luna the design ID and current front page, or a plain sample front for a new format. Ask it to find and download real examples beside the baseline and verify that each image opens.
   - Pick one artifact to guide the whole front, then find examples for details such as material, lettering, and ornament.
   - For a periodical with different cover and inside layouts, study both.
   - Compare the format with its closest stock design. Its material or layout should give it a distinct identity even in a text-only issue.
   - Record links, credits, reuse terms, and the cues to borrow.
2. **Ask Claude Code Opus for the first study.** Give it the baseline, reference images, sample issue, and one output path. Opus draws the first SVGs and composes the page as a single offline HTML file with fonts and art embedded. Keep the sample copy, evidence, links, and controls so each study can be compared with the baseline.
3. **Review a fresh rendering, then share the HTML.** Check ordinary, breaking, and analysis editions at 1200 and 360 pixels, a text-only issue to see what the frame contributes, and a long page for seams and repeated motifs. Share the HTML with links to the historical references. After feedback, send only the requested SVG revisions to GPT-6.2 Astra; Opus revises the composition and integrates the art.
4. **Port after approval.** Use GPT-6.2 Sol for independent production changes. Compare fresh reader screenshots with the approved HTML at both widths for the same artwork, framing, and text placement. Keep one writer for shared files, and give each design in a batch its own folder so work can run in parallel.

Keep [Design decisions](#design-decisions) to the current direction and its sources, put lessons that apply across designs in the guidelines, and keep working files and iteration history out of the guide.

### Capture design screenshots

Review a fresh screenshot during design. Leave builds, automated tests, and programmatic fixes for implementation. Capture a stock layout from source with installed Edge or Chrome:

```sh
npm run newspaper:screenshots -w vox-agents -- --design steam-press-broadsheet --layout broadsheet --width 360
```

Without filters, the command captures the stock sample fronts. The default width is 1000 pixels, the command reports its output folder, and the captures show vote icons in the game's control positions. For a recorded issue, use a [replay PNG](replay.md#generate-examples-from-the-command-line).

## Design guidelines

These rules apply to a new format and to changes in an existing one.

| Topic | Rule |
| --- | --- |
| Whole artifact | Match how the source allocates space and color before borrowing motifs. Compare the silhouette, writing field, proportions, and placement of the strongest marks at reading size. Let the material shape the navigation and divisions; simple rules, spacing, printed labels, or incisions often fit better than a row of boxed controls. |
| Shared tradition | For a shared design, find an artifact from each tradition and build on traits they have in common. Identify restored or reconstructed color. |
| Material surface | Compare the surface in each reference before making a texture. A painted board shows grain where the ground flakes away, rag paper takes a light wash and crease, and newsprint can show pulp, oxidized edges, and uneven ink. Give each its own surface. |
| Sheets and folds | Keep folds in a gutter or outside the text after the columns stack. When sheets overlap, let cut edges, uneven gaps, and changes in paper tone show the join. Use broad tonal changes as well as small detail, and keep the copy area quiet even on long pages. |
| Wood and old displays | Let wood grain follow each piece and continue through a cut recess at a darker tone. For an old display, study the bezel, reflections, and light on the glass while the screen is on. |
| Ornaments | Put a few distinctive ornaments where they render even when stories have no art: in the title, section marks, a side, or the foot. Match the source's form first. Keep a defining ornament when trimming the header. |
| Lettering sources | For a letter, study the papers, inks, spacing, and marks on actual correspondence before borrowing decoration from a book or painting. A carved seal can inform the shape and pressure of a topic mark; invent the mark itself. |
| Drawn marks | Draw handmade rules as strokes with varied pressure and ends. Give repeated story divisions a small set of forms that stay consistent when the page reflows. When the source uses painted figures, follow their silhouettes and vary their size, spacing, and placement. |
| Type choice | Compare a few licensed faces in the actual masthead, headlines, and body. Look for the source's stroke angle, weight, and letter shapes, and for how it changes type to signal different kinds of text. If the source uses a different script, try the Latin glyphs of a typeface made for that script. For a fixed brush nameplate, draw the actual title with the reference's stroke shapes and spacing. |
| Type at reading size | Check that any dry ink or wear still reads at the smallest display size. Embed only the glyph ranges the study needs. Save the strongest forms for short display text, keep body text easy to read, and check wrapping at reading size. Give local lettering a job, such as naming a publisher or marking a supplement, with a gloss where useful. |
| Subheadlines | Briefs use a compact italic in the body typeface by default. When a design styles its own subheadlines, check that the headline still reads first and that the credit and body have room. |
| Story placement | Use a short masthead and minimal top margin. On wide paper, arrange the ordinary front as two pairs of whole reports, read across the top pair first, then across the next. Stack them in the same order on narrow paper. |
| Leads and columns | Give a breaking or analysis lead the full row above paired briefs. Keep one continuous text column per story and scale title type before reducing body size. The [families table](#families-and-designs) covers formats that use a different reading order. |
| Controls | Make tabs and votes look like part of the artifact and leave room to use them. Underline links in body or border ink; reserve red for printed accents. Use headline symbols only if the source supports them. |
| Category marks | Draw a distinct SVG per category, label each mark for accessibility, and review mixed and untagged stories at reading size. |
| Dates and credits | Print the issue date once where it fits and distinguish a story's observation turn from an issue turn standing in for it. Skip generic taglines, standalone Sources blocks, and repeated credits. Put attribution and caveats with the evidence. |
| Pictorial counts | For pictorial counts, keep each unit the same size and give a key, exact values, and explicit labels for missing observations. |

## Add or change a design

1. Add or edit a JSON entry in `vox-agents/newspaper/designs/`. Set its format label, fallback masthead, family, layouts, and page labels. Keep the design ID stable for overlays and archived issues. Set `when` and `weight` for [era and civilization coverage](#which-design-runs), using shortcuts from `constants.json`, such as `self.is.westAsian`.
2. Reuse a family and its markup where possible. Scope shared family CSS under `vox-agents/newspaper/src/reader/families/` by `data-design`. Scope individual publication CSS by `data-publication-design` and import it after its family in `reader.css`. A new family also needs a presentation schema entry, layout defaults, and vote icons under `newspaper/public/assets/families/`.
3. Register any [artwork](#design-assets). Use a [rendering option](#rendering-options) if the design needs extra markup. Review the result with [fresh screenshots](#capture-design-screenshots).

## Rendering options

Stock designs can add or rearrange reader markup with a `rendering` block. The reader resolves it from the saved design ID using `getDesignRendering` in `vox-agents/src/newspaper/renderer/design-rendering.ts`. Designs without a block, including custom overlay designs, use the family's default markup.

| Option | What it does | Stock designs |
| --- | --- | --- |
| `headlineTopicMark: true` | Adds a category icon or label for the highest priority recognized story tag. | Winged-Sun Papyrus, Cracked Oracle Shell, Cuneiform Tablet, Forum Bronze, Painted Procession Panel, Scented Court Letters, Bound Palm Leaves, Painted Screenfold, Knotted Cord Account, Cut-and-Paste Zine |
| `accountTimeline: true` | Gives each post a recurring category account, avatar, and turn. | Endless Scroll |
| `reportPages: true` | Adds a numbered edition overview and a page for each report in the browser. Game pages keep the full reports and link from the overview. | E-Paper Edition |
| `storyTurn` | Places a turn in a date box, margin docket, dateline, or beside the headline or entry. A dateline uses the issue turn when the observation turn is missing and labels it accordingly. | Stargazer’s Almanack, Courier Slips, Quayside Ledger, Teletext Screen |
| `registerEntries` | Splits a story into a heading cell and an account cell. `pageLayouts` limits it to some page layouts, `briefsOnly` to briefs. | None in stock |
| `briefHeadingCell: true` | Groups a brief's headline and observation turn with its printed address. | Teletext Screen |
| `evidenceFirst: true` | Puts an analysis lead's evidence before its text. | Pictogram Bulletin |
| `evidenceMarks: "crates"` | Shows comparable lead percentages as equal units of ten, with partial units, exact values, and a key. | Pictogram Bulletin |
| `evidenceMarks: "bars"` | Shows comparable lead percentages as scaled bars with exact values. A missing observation has no filled bar. | Scented Court Letters, Imperial Purple Codex, Serpent Runestone, Winter Count Hide, Stamped Bark Cloth, Embroidered Frieze, Pink Market Sheet, Woodcut Tidings, Constructivist Journal |
| `evidenceMarks: "dots"` | Plots comparable percentages on a shared scale in table order. An open ring marks a missing observation, and the table carries the actual values and labels. | Caravan Manuscript |
| `leadCover` | Turns the lead image into cover art: `image-first` above the copy, `side-panel` beside a copy panel. | Glossy Photo Weekly, Brocade Picture News |
| `mastheadImprint` | `issue` adds the cutoff label as an issue line; `edition` adds the edition number and the cutoff unless the date is printed elsewhere; `returns` puts numbered section tabs and the cutoff in boxes beside the title. The editor records an edition number only for `edition` designs. | Coffeehouse Half-Sheet, Steam-Press Broadsheet, Brocade Picture News, Hawker’s Handbill, E-Paper Edition, Union Press Weekly, Pink Market Sheet, Brazilian Lithographic Weekly |
| `mastheadDate` | Adds the cutoff date to the masthead register (`register`) or the title (`title`). | Painted Procession Panel, Wax Dispatch Tablet, Scented Court Letters, Imperial Purple Codex, Winter Count Hide, Stamped Bark Cloth, Illuminated Town Book, Serpent Runestone, Embroidered Frieze, Caravan Manuscript, Courier Slips, Woodcut Tidings, Quayside Ledger, Coffeehouse Half-Sheet, Stargazer’s Almanack, Voyager’s Chart, Ottoman Official Gazette, Constructivist Journal, Zulu Letterpress Weekly, Central Daily Press |
| `mastheadNameplate` | Prints the ornament as the masthead for the named title, with a running title and optional gloss in the date register. Artwork can carry its own lettering and language, and custom titles appear as text. | Zulu Letterpress Weekly, Central Daily Press |
| `titleOrnamentBefore` | Sets the words a masthead ornament appears before. Without those words, the ornament goes below the title. | Quayside Ledger |
| `sectionCatchword: true` | Prints a control at the foot of the page that opens the next section. | Coffeehouse Half-Sheet |
| `dispatchFields: true` | Prints an office filing box at the masthead and puts the turn, message number, and word count above each dispatch. | Telegram Form |
| `frontPageBanner: true` | Prints the front page's headlines above the nameplate. | Evening Extra |
| `mastheadLegend` | Adds a printed label with its language and an English gloss. `placement: "masthead"` keeps the label with the title when the date is in the register. | Brocade Picture News, Woodcut Tidings, Ottoman Official Gazette |
| `storyOrder: "observed-turn"` | Puts the lead first, then stories by observation turn, with undated stories last. | Stargazer’s Almanack |
| `frontStacks: true` | Flows the ordinary front down two stacks before crossing the gutter. | Asymmetric Grid |
| `storyGrouping: "leaves"` | Puts the lead on its own leaf and pairs briefs on leaves with a stitch between. | Bound Palm Leaves |
| `storyGrouping: "film-strips"` | Pairs briefs on numbered strips and puts lead evidence in its own frame. | Darkroom Contact Sheet |
| `overlay: "cotton-cords"` | Draws hanging cotton cords over the publication. | Knotted Cord Account |
| `overlay: "serpent-stone"` | Fits one painted stone face behind the masthead and active page. | Serpent Runestone |
| `overlay: "tanned-hide"` | Fits an irregular hide and its painted marks around the masthead and active page. | Winter Count Hide |
| `overlay: "bark-cloth"` | Draws a continuous fibrous sheet with a printed shoulder and a worn hem. | Stamped Bark Cloth |

When a new template needs markup that no option produces, add an option to the schema in `design-rendering.ts` and to the reader. Name it for the behavior it provides. Reuse an existing option when one fits instead of checking a design ID in `story.ts` or `mount.ts`.

For headline marks and feed accounts, tag priority is military, congress, science, religion, culture, trade, economy, cities, domestic, international, and politics. The older `foreign` tag counts as international.

## Families and designs

A family supplies shared reader markup. The stock catalogue below maps each design to its family and links to its reference or design direction.

| Stock design | Family |
| --- | --- |
| [Forum Bronze](design-decisions.md#forum-bronze) (`forum-bronze`) | `inscription` |
| [Painted Procession Panel](design-decisions.md#painted-procession-panel) (`painted-procession-panel`) | `folio` |
| [Wax Dispatch Tablet](design-decisions.md#wax-dispatch-tablet) (`wax-dispatch-tablet`) | `folio` |
| [Cracked Oracle Shell](design-decisions.md#cracked-oracle-shell) (`cracked-oracle-shell`) | `folio` |
| [Cuneiform Tablet](design-decisions.md#cuneiform-tablet) (`cuneiform-tablet`) | `folio` |
| [Winged-Sun Papyrus](design-decisions.md#winged-sun-papyrus) (`winged-sun-papyrus`) | `folio` |
| [Scented Court Letters](design-decisions.md#scented-court-letters) (`scented-court-letters`) | `folio` |
| [Bound Palm Leaves](design-decisions.md#bound-palm-leaves) (`bound-palm-leaves`) | `folio` |
| [Painted Screenfold](design-decisions.md#painted-screenfold) (`painted-screenfold`) | `folio` |
| [Knotted Cord Account](design-decisions.md#knotted-cord-account) (`knotted-cord-account`) | `folio` |
| [Winter Count Hide](design-decisions.md#winter-count-hide) (`winter-count-hide`) | `folio` |
| [Stamped Bark Cloth](design-decisions.md#stamped-bark-cloth) (`stamped-bark-cloth`) | `folio` |
| [Serpent Runestone](design-decisions.md#serpent-runestone) (`serpent-runestone`) | `folio` |
| [Imperial Purple Codex](design-decisions.md#imperial-purple-codex) (`imperial-purple-codex`) | `folio` |
| [Illuminated Town Book](design-decisions.md#illuminated-town-book) (`illuminated-town-book`) | `folio` |
| [Embroidered Frieze](design-decisions.md#embroidered-frieze) (`embroidered-frieze`) | `folio` |
| [Caravan Manuscript](design-decisions.md#caravan-manuscript) (`caravan-manuscript`) | `folio` |
| [Courier Slips](design-decisions.md#courier-slips) (`courier-slips`) | `folio` |
| [Woodcut Tidings](design-decisions.md#woodcut-tidings) (`woodcut-tidings`) | `folio` |
| [Quayside Ledger](design-decisions.md#quayside-ledger) (`quayside-ledger`) | `folio` |
| [Coffeehouse Half-Sheet](design-decisions.md#coffeehouse-half-sheet) (`coffeehouse-half-sheet`) | `folio` |
| [Stargazer’s Almanack](design-decisions.md#stargazers-almanack) (`stargazers-almanack`) | `folio` |
| [Voyager’s Chart](design-decisions.md#voyagers-chart) (`voyagers-chart`) | `folio` |
| [Steam-Press Broadsheet](design-decisions.md#steam-press-broadsheet) (`steam-press-broadsheet`) | `broadsheet` |
| [Ottoman Official Gazette](design-decisions.md#ottoman-official-gazette) (`ottoman-official-gazette`) | `folio` |
| [Brocade Picture News](design-decisions.md#brocade-picture-news) (`brocade-picture-news`) | `folio` |
| [Hawker’s Handbill](design-decisions.md#hawkers-handbill) (`hawkers-handbill`) | `folio` |
| [Brazilian Lithographic Weekly](design-decisions.md#brazilian-lithographic-weekly) (`brazilian-lithographic-weekly`) | `folio` |
| [Zulu Letterpress Weekly](design-decisions.md#zulu-letterpress-weekly) (`zulu-letterpress-weekly`) | `folio` |
| [Central Daily Press](design-decisions.md#central-daily-press) (`central-daily-press`) | `folio` |
| [Evening Extra](design-decisions.md#evening-extra) (`evening-extra`) | `folio` |
| [Union Press Weekly](design-decisions.md#union-press-weekly) (`union-press-weekly`) | `folio` |
| [Pink Market Sheet](design-decisions.md#pink-market-sheet) (`pink-market-sheet`) | `folio` |
| [Tendril Monthly](design-decisions.md#tendril-monthly) (`tendril-monthly`) | `folio` |
| [Telegram Form](design-decisions.md#telegram-form) (`telegram-form`) | `folio` |
| [Sunday Funnies](design-decisions.md#sunday-funnies) (`sunday-funnies`) | `folio` |
| [Pictogram Bulletin](design-decisions.md#pictogram-bulletin) (`pictogram-bulletin`) | `folio` |
| [Constructivist Journal](design-decisions.md#constructivist-journal) (`constructivist-journal`) | `folio` |
| [Glossy Photo Weekly](design-decisions.md#glossy-photo-weekly) (`glossy-photo-weekly`) | `folio` |
| [Asymmetric Grid](design-decisions.md#asymmetric-grid) (`asymmetric-grid`) | `folio` |
| [Darkroom Contact Sheet](design-decisions.md#darkroom-contact-sheet) (`darkroom-contact-sheet`) | `folio` |
| [Cut-and-Paste Zine](design-decisions.md#cut-and-paste-zine) (`cut-and-paste-zine`) | `folio` |
| [Teletext Screen](design-decisions.md#teletext-screen) (`teletext-screen`) | `folio` |
| [Mission Console](design-decisions.md#mission-console) (`mission-console`) | `folio` |
| [Endless Scroll](design-decisions.md#endless-scroll) (`endless-scroll`) | `feed` |
| [E-Paper Edition](design-decisions.md#e-paper-edition) (`epaper-edition`) | `folio` |

## Which design runs

Once there are enough stories to publish, the editor draws among eligible designs by these rules:

| Selection rule | Behavior |
| --- | --- |
| Draw pool | Designs with positive weight, a printable fallback title, and an eligible layout for the edition. |
| Competitive design | An eligible design whose weight is at least half the strongest design's weight. |
| First three published issues | A competitive design stays. |
| Later checks | After the first three issues, it joins a weighted draw at each check. |
| After six published issues | The next draw leaves it out if another competitive design is eligible. |
| Skipped checks | Do not advance the run. |

Use `when` to rule out a format that would be out of place. Knotted Cord Account, for example, fits the South American civs from Ancient through Renaissance, with extra weight for The Inca. Keep a general option for each era and a fallback if the era is missing. Compare choices across civs with the catalogue audit, and use `designSelection` in the [CLI replay audit](replay.md#iterate-on-a-rule-or-overlay) to see what happened in a recorded game.

A design's layouts choose how the stories on a page look. The [editor](editorial.md#pages-and-designs) fills pages by these rules:

| Layout rule | Behavior |
| --- | --- |
| Front | Four briefs and an optional lead. |
| Section | 2 or 4 briefs and an optional lead. |
| Breaking layouts | Front only. A breaking page emphasizes the lead. |
| Required layouts | Each design needs an unconditional ordinary and breaking layout with positive constant weights. |
| Stock layouts | Ordinary, breaking, and analysis. |
| Analysis layouts | Most put evidence beside the story on wide sheets and below it on narrow sheets. |
| Resize | Rearranges the same articles. |

### Audit coverage by civilization and era

From the repository root with workspace dependencies installed, build MCP with `npm run build -w mcp-server`, then run:

```sh
npm run newspaper:audit-designs
npm run --silent newspaper:audit-designs -- --json
```

The report shows which civs have few choices, which designs fall below the draw cutoff, and which groups get choices that a generic civ cannot draw or can draw only at a lower weight. The JSON includes each eligible design's raw and draw weights by civ and era. Add `--breaking` to check a breaking front instead of a regular one. The audit uses the stock catalogue and a synthetic opening issue with a known civ, no ideology, and no game events or prior issues, so it measures the draw pool. Use replay to study publication frequency and mastheads.

## Design assets

Declare built-in images and ornaments in the design's `assetDefinitions`. The registered ID combines the design and local IDs: Steam-Press Broadsheet's `harbour` becomes `steam-press-broadsheet.harbour`. Overlays and saved issues refer to these bundled IDs, so keep an ID while an existing issue still uses it.

1. Place the file under `vox-agents/newspaper/public/assets/designs/<design id>/`.
2. Give its definition a unique local ID, kind (`image` or `ornament`), media type, dimensions, license, and attribution. Set `path` to a relative path starting with `assets/`, such as `assets/designs/steam-press-broadsheet/harbour.png`. Omit dot segments and URL syntax.
3. Reference the registered ID in `presentation.assets.ornamentAssetId` or in an article's `image.assetId`. An article image requires `altText` and can also have a caption.
4. When packaging the approved design, run `npm run build:newspaper -w vox-agents` to bundle the declarations and copy the assets.

## Design decisions

Each design's references, visual direction, and reuse terms are in [design decisions](design-decisions.md). Check that page before changing a stock design's material, type, or ornaments. It covers every design in the [families table](#families-and-designs).

## Rendering constraints

- Pair briefs when the paper is wider than 760 CSS pixels. Keep copy, links, votes, and evidence in reading order at every width. Use the margins in `vox-agents/src/newspaper/renderer/layout.ts` so the reader and export have the same geometry.
- The browser styles the selected tab, and the game draws its own selection. Use `--vd-vote-background` when the exported vote icons need a background.
- Use paper, ink, and accent tokens for rules and controls, and bundle artwork for intricate motifs. Give browser ornaments an export equivalent and avoid CSS filters. For example, the inscription's fixed bottom frieze ends the exported page.
- Style figures through `vd-number` and names through `vd-name`. Names are underlined by default.
