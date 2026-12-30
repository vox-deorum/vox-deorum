# Newspaper designs

This page is for a developer or designer who studies, adds, reviews, or packages a stock newspaper design. A design supplies the layout, type, colors, and ornaments for the reader and game export, and each stock design declares when it can run.

Work runs from study to packaging. An audit or replay gap in [design selection](../editorial/design-selection.md) sends the work back to study.

```mermaid
flowchart TD
    S["Study a design<br/>references, first study, review, screenshots"] --> A["Add or change a design<br/>entry, family, markup"]
    A --> R["Rendering options and constraints<br/>extra markup, front arrangement, export"]
    R --> P["Design assets<br/>artwork, votes, build"]
    P --> W["Which design runs<br/>eligibility, weights, coverage"]
    W -->|coverage gap| S
```

## Study a design

1. **Find three useful references.** Give GPT-6-Luna the design ID and current front page, or a plain sample front for a new format. Ask it to find and download real examples beside the baseline and verify that each image opens.
   - Pick one artifact to guide the whole front, then find examples for details such as material, lettering, and ornament.
   - For a periodical with different cover and inside layouts, study both.
   - Compare the format with its closest stock design. Its material or layout should give it a distinct identity even in a text-only issue.
   - Record links, credits, reuse terms, and the cues to borrow.
2. **Ask Claude Code Opus for the first study.** Give it the baseline, reference images, sample issue, and one output path. Opus draws the first SVGs and composes the page as a single offline HTML file with fonts and art embedded. Keep the sample copy, evidence, links, and controls so each study can be compared with the baseline.
3. **Review a fresh rendering, then share the HTML.** Check ordinary, breaking, and analysis editions at 1200 and 360 pixels, a text-only issue to see what the frame contributes, and a long page for seams and repeated motifs. Share the HTML with links to the historical references. After feedback, send only the requested SVG revisions to GPT-6.2 Astra; Opus revises the composition and integrates the art.
4. **Port after approval.** Use GPT-6.2 Sol for independent production changes. Compare fresh reader screenshots with the approved HTML at both widths for the same artwork, framing, and text placement. Keep one writer for shared files, and give each design in a batch its own folder so work can run in parallel.

Record each design's current direction and sources in [design decisions](design-decisions.md), and check that page before changing a stock design's material, type, or ornaments. Put lessons that apply across designs in the [guidelines](#design-guidelines), and keep working files and iteration history out of both pages.

### Capture design screenshots

Review a fresh screenshot during design. Leave builds, automated tests, and programmatic fixes for implementation. Capture a stock layout from source with installed Edge or Chrome:

```sh
npm run newspaper:screenshots -- --design steam-press-broadsheet --layout broadsheet --width 360
```

The command renders the sample front page of each matching design and layout in the export layout, with vote icons shown in their slots. Without `--design` or `--layout` it captures every stock layout. `--width` defaults to 1000 pixels. Each capture is saved as `<design id>/<layout id>.png` under `temp/newspaper-screenshots/` at the repository root unless `--output` names another folder. These are browser captures, not Civ V screenshots; for a recorded issue, use a [replay PNG](../editorial/replay.md#generate-examples-from-the-command-line).

Check a new design with recorded issues too, since they differ from the samples. In a turn 124 recording, no story had a picture, most front pages had four stories and no lead, and most headlines linked a name.

## Design guidelines

These rules apply to a new format and to changes in an existing one.

| Topic | Rule |
| --- | --- |
| Whole artifact | Match how the source allocates space and color before borrowing motifs. Compare the silhouette, writing field, proportions, and placement of the strongest marks at reading size. Let the material shape navigation and divisions; simple rules, spacing, printed labels, or incisions often fit better than a row of boxed controls. For a design shared by several traditions, find an artifact from each tradition, build on traits they have in common, and identify restored or reconstructed color. |
| Material surface | Compare the surface in each reference before making a texture. A painted board shows grain where the ground flakes away, rag paper takes a light wash and crease, and newsprint can show pulp, oxidized edges, and uneven ink. Let wood grain follow each piece and continue through a cut recess at a darker tone. For an old display, study the bezel, reflections, and light on the glass while the screen is on. Use broad tonal changes as well as small detail, and keep the copy area quiet even on long pages. |
| Sheets and folds | Keep folds in a gutter or outside the text after the columns stack. When sheets overlap, let cut edges, uneven gaps, and changes in paper tone show the join. |
| Ornaments and drawn marks | Put a few distinctive ornaments where they render even when stories have no art: in the title, section marks, a side, or the foot. Match the source's form first, and keep a defining ornament when trimming the header. Draw handmade rules as strokes with varied pressure and ends, give repeated story divisions a small set of forms that survive reflow, and follow the silhouettes of painted figures while varying their size, spacing, and placement. |
| Lettering and type | Study real lettering before borrowing decoration: for a letter, the papers, inks, spacing, and marks on actual correspondence; a carved seal can inform a topic mark, but invent the mark. Compare a few licensed faces in the actual masthead, headlines, and body for the source's stroke angle, weight, and letter shapes, and for how it changes type to signal different kinds of text. For another script, try the Latin glyphs of a typeface made for it. For a fixed brush nameplate, draw the actual title with the reference's stroke shapes and spacing. Give local lettering a job, such as naming a publisher, with a gloss where useful. |
| Type at reading size | Check that dry ink or wear still reads at the smallest display size, and embed only the glyph ranges the study needs. Save the strongest forms for short display text, keep body text easy to read, check wrapping at reading size, and scale title type before reducing body size. Briefs use a compact italic subheadline in the body typeface by default; a design that styles its own must keep the headline first and leave room for credit and body. |
| Reading order | Use a short masthead and minimal top margin. Keep one continuous text column per story and keep copy, links, votes, and evidence in reading order at every width. See the [front arrangement](#stock-front-arrangement) for how stories pair. |
| Controls | Make tabs and votes look like part of the artifact and leave room to use them. Underline links in body or border ink; reserve red for printed accents. Use headline symbols only if the source supports them. |
| Category marks | Draw a distinct SVG per category, label each mark for accessibility, and review mixed and untagged stories at reading size. |
| Dates, credits, and evidence | Print the issue date once where it fits, and distinguish a story's observation turn from an issue turn standing in for it. Skip generic taglines, standalone Sources blocks, and repeated credits; put attribution and caveats with the evidence. For pictorial counts, keep each unit the same size and give a key, exact values, and explicit labels for missing observations. |

## Add or change a design

A stock design is one JSON entry in `vox-agents/newspaper/designs/`.

| Field | Rule | Example |
| --- | --- | --- |
| `label` | Names the format that readers see. Leave real-world proper names out. | **Steam-Press Broadsheet** |
| `id` | Stable kebab-case name used by overlays and archived issues. | `steam-press-broadsheet` |
| `title` | Fallback masthead. Fit the format without naming a real place or publication. | *The Morning Ledger* |
| `civilizationTitles` | Optional titles keyed by civilization name, plus `"*"` for any civilization. The masthead uses the first printable choice: the exact title for the receiver's civilization, then the `"*"` title when the civilization is known, then `title`. A choice is printable when all its placeholders can be filled, so an exact title that needs an unknown capital falls through to the `"*"` title. | `"*": "The {{terms.capital}} Wonder Sheet"` |

1. Add or edit the entry. Set its label, fallback masthead, family (`presentation.rendererFamily`), layouts, and page labels. Keep the design ID stable. Set `when` and `weight` for [era and civilization coverage](../editorial/design-selection.md#which-design-runs), using shortcuts from `constants.json`, such as `self.is.westAsian`.
2. Reuse a [family](#families-and-designs) and its markup where possible. Shared family CSS under `vox-agents/newspaper/src/reader/families/` is scoped by `data-design`. Scope one publication's CSS by `data-publication-design` and import it after its family in `reader.css`.
3. Use a [rendering option](#rendering-options) if the design needs extra markup, and follow the [rendering constraints](#rendering-constraints).
4. Register any [artwork and vote icons](#design-assets), then review the result with [fresh screenshots](#capture-design-screenshots).

## Families and designs

A family supplies shared reader markup, default vote icons, and layout defaults. The four families are fixed in the presentation schema ([`contracts/design.ts`](../../../../../vox-agents/src/newspaper/contracts/design.ts)); a new family also needs a schema entry, layout defaults, and vote icons under `newspaper/public/assets/families/`.

| Family | Stock designs |
| --- | --- |
| `inscription` | [Forum Bronze](design-decisions.md#forum-bronze) |
| `broadsheet` | [Steam-Press Broadsheet](design-decisions.md#steam-press-broadsheet) |
| `feed` | [Endless Scroll](design-decisions.md#endless-scroll) |
| `folio` | Every other stock design, such as [Handprint Shelter](design-decisions.md#handprint-shelter), [Quayside Ledger](design-decisions.md#quayside-ledger), and [Teletext Screen](design-decisions.md#teletext-screen). Folios use the broadsheet vote icons unless they register their own. |

[Designs at a glance](design-decisions.md#designs-at-a-glance) lists every stock design with its tradition and main reference. Each JSON file in the [stock design catalogue](../../../../../vox-agents/newspaper/designs/) is the authoritative entry for its family, layouts, and rendering options.

## Rendering options

Stock designs can add or rearrange reader markup with a `rendering` block. `getDesignRendering` in [`design-rendering.ts`](../../../../../vox-agents/src/newspaper/renderer/design-rendering.ts), which also holds the option schema, looks up the issue's saved design ID among the built-in designs. An unknown ID gets an empty block and the family's default markup; an overlay that keeps a stock design ID also keeps that design's rendering choices.

The examples below are representative. Search the [stock design catalogue](../../../../../vox-agents/newspaper/designs/) for an option to see every design that uses it; [`steam-press-broadsheet.json`](../../../../../vox-agents/newspaper/designs/steam-press-broadsheet.json) shows a complete entry with a `rendering` block and `assetDefinitions`.

| Option | What it does | Example designs |
| --- | --- | --- |
| `headlineTopicMark: true` | Adds a category icon or label for the highest priority recognized story tag. | Forum Bronze, Cut-and-Paste Zine |
| `footerTopicMark: true` | Puts the same category mark beside the votes at the foot of each story. | Rotogravure Weekly |
| `accountTimeline: true` | Gives each post a recurring category account, avatar, and turn. | Endless Scroll |
| `reportPages: true` | Adds a numbered edition overview and, in the browser, a page and contents rail for each report. Game pages keep the full reports and link from the overview. | E-Paper Edition |
| `storyTurn` | Places the observation turn in a date box, margin docket, dateline, beside the headline or entry, or by the votes (`footer`). Without an observation turn, a dateline prints the issue turn labelled as such and the footer prints nothing. | Quayside Ledger (`dateline`), Potsherd Dispatches (`footer`) |
| `registerEntries` | Splits a story into a heading cell and an account cell. `pageLayouts` limits it to some page layouts, `briefsOnly` to briefs. | Central Daily Press |
| `briefHeadingCell: true` | Groups a brief's headline and observation turn with its printed address. | Teletext Screen |
| `evidenceFirst: true` | Puts an analysis lead's evidence before its text. | Pictogram Bulletin |
| `evidenceMarks` | Shows comparable lead percentages as `crates` (equal units of ten with partial units, exact values, and a key), `bars` (scaled bars with exact values; a missing observation has no filled bar), or `dots` (a shared scale in table order; an open ring marks a missing observation, and the evidence table carries the exact values and labels). | Pictogram Bulletin (`crates`), Woodcut Tidings (`bars`), Caravan Manuscript (`dots`) |
| `leadCover` | Turns the lead image into cover art: `image-first` above the copy, `side-panel` beside a copy panel. | Glossy Photo Weekly, Brocade Picture News |
| `mastheadImprint` | `issue` adds the cutoff label as an issue line; `edition` adds the edition number and the cutoff unless the date is printed elsewhere; `returns` puts numbered section tabs and the cutoff in boxes beside the title. The editor records an edition number only for `edition` designs. | Steam-Press Broadsheet (`edition`), Pink Market Sheet (`returns`); none uses `issue` |
| `localizedEdition` | Prints the edition number a second time after a label in another language, in that language's numerals. It needs `mastheadImprint: "edition"`. | Rotogravure Weekly |
| `mastheadDate` | Adds the cutoff date to the masthead register (`register`) or the title (`title`). | Scribe’s Roll (`register`), Stargazer’s Almanack (`title`) |
| `mastheadNameplate` | Prints the ornament as the masthead for the named title, with an optional running title and gloss in the date register. Artwork can carry its own lettering and language; custom titles appear as text. | Handprint Shelter, Zulu Letterpress Weekly |
| `titleOrnamentBefore` | Sets the words a masthead ornament appears before. When the title contains them after its first character, the ornament sits inside the title; otherwise it takes its normal masthead position. A nameplate design ignores this option. | Quayside Ledger |
| `sectionCatchword: true` | Prints a control at the foot of the page that opens the next section. | Coffeehouse Half-Sheet |
| `dispatchFields: true` | Prints an office filing box at the masthead and puts the turn, message number, and word count above each dispatch. | Telegram Form |
| `frontPageBanner: true` | Prints the last story's headline above the nameplate, or the lead's on a breaking front. | Evening Extra |
| `steppedOpener: true` | Sets each page's first story as a poster headline, with its first sentence as a deck, and sizes them to end level with the stories beside it. | Evening Extra |
| `storyScenes: true` | Stands a drawn scene for its topic beside each story, without repeating one on a page. | Embroidered Frieze |
| `mastheadLegend` | Adds a printed label with its language and an English gloss. `placement: "masthead"` keeps the label with the title when the date is in the register. | Ottoman Official Gazette |
| `storyOrder: "observed-turn"` | Puts the lead first, then stories by observation turn, with undated stories last. | Stargazer’s Almanack |
| `frontStacks: true` | Flows the ordinary front down two stacks before crossing the gutter. | Asymmetric Grid |
| `storyGrouping` | `leaves` puts the lead on its own leaf and pairs briefs on leaves with a stitch between; `film-strips` pairs briefs on numbered strips and puts lead evidence in its own frame; `cover` puts the first story on a magazine cover, with the other headlines as links down its edge, and sets the rest on inside pages. | Bound Palm Leaves, Darkroom Contact Sheet, Newsstand Photo Monthly (`cover`) |
| `storyCards: true` | Prints each story as a phone story card with progress segments, a topic label, its turn, and a sticker, and puts a round topic picture on each section tab. | Story Cards |
| `overlay` | Draws a decorative layer: `cotton-cords` hangs the reports on cotton cords, `serpent-stone` fits one painted stone face behind the masthead and active page, `tanned-hide` fits an irregular hide around them and paints a trail and figures between the stories, and `bark-cloth` draws a continuous fibrous sheet with a printed shoulder and a worn hem. | Knotted Cord Account (`cotton-cords`), Winter Count Hide (`tanned-hide`) |

When a new template needs markup that no option produces, add an option to the schema in `design-rendering.ts` and to the reader, named for the behavior it provides. Reuse an existing option when one fits instead of checking a design ID in `story.ts` or `mount.ts`.

For headline marks and feed accounts, tag priority is military, congress, science, religion, culture, trade, economy, cities, domestic, international, and politics. The older `foreign` tag counts as international.

## Stock front arrangement

By default, a wide page pairs print briefs, and a page with a lead puts it above them. The renderer browser tests check these patterns at 1200 and 360 CSS pixels:

| Front | Arrangement | Examples |
| --- | --- | --- |
| Ordinary, wide | The lead takes the full row and briefs pair evenly below it. | Forum Bronze and most other fronts |
| Ordinary, wide | The lead shares the first row with one brief; the remaining briefs pair below. | Quayside Ledger, the default `broadsheet` family layout |
| Breaking or analysis, wide | The lead takes the full row above paired briefs. | Most fronts |
| Staggered, wide | Paired briefs start below the lead, and the right one may start a little lower than its partner. | Brocade Picture News |
| Pasted scraps, wide | Pairs of overlapping scraps over a picture ground, with a fifth story across the foot. | Cut-and-Paste Zine |
| Columns, wide | Whole stories stand in columns, read down each column in turn. | Steam-Press Broadsheet (three ruled columns), Knotted Cord Account (two strands, with a lead above them) |
| Poster and rail, wide | A large first story stands beside a rail of short ones. When the rail is full, the second story goes under the first. | Evening Extra |
| Main piece and bank, wide | A large first story stands beside two smaller ones, with the rest across the foot. | Mission Console, Potsherd Dispatches |
| Stepped, wide | One story to a row, each beside or over the last. | Embroidered Frieze, Scented Court Letters, Voyager’s Chart |
| Trail, wide | Rows pair a wide story with a narrow one and swap sides on the way down. A lead stands above them. | Winter Count Hide |
| Diagonal, wide | Stories step down the two sides of a diagonal cut. | Constructivist Journal |
| Interlocking, wide | Each story is an L of heading and account, and the next fills its corner. | Central Daily Press |
| Comic page, wide | The second story is set into the corner of the first, above tiers of uneven panels. | Sunday Funnies |
| Two stacks, wide | An ordinary front flows down two stacks. A breaking or analysis lead gets a wider text column beside its picture or evidence, and later sections pair their stories. | Asymmetric Grid |
| Single list | Briefs stay in one list. The contents directory can sit beside a breaking lead. | Teletext Screen |
| Feed | Posts read as one feed. | Endless Scroll |
| Leaves | At every width the lead opens on its own leaf and later leaves hold two briefs each with a stitch between. On wide paper the two briefs on a leaf sit side by side; on narrow paper they stack. | Bound Palm Leaves, Angular Script Leaf |
| Magazine cover, wide | The first story fills the cover. Inside pages pair an even number of stories; an odd number ends in a row of three. | Newsstand Photo Monthly |
| Three across, wide | The first story takes the full row, briefs run three across, and a single leftover becomes a strip. | Rotogravure Weekly |
| Card shelf, wide | Portrait cards stand three or four to a row, and a lead with a picture or figures, or with four briefs after it, opens across the whole shelf above them. | Story Cards |
| 760 CSS pixels and narrower | Every front keeps one column and stacks in reading order. | All |

On a wide page that pairs briefs, a page without a lead pairs its stories from the first row in reading order. Some designs always give the first story the full row, even without a lead: Angular Script Leaf, Carbon-Copy Typescript, Newsstand Photo Monthly, and Rotogravure Weekly. A single-list design such as Teletext Screen keeps one list, and narrow pages still stack.

## Rendering constraints

- Keep `.vd-page-content` at the measured width. The game export stops with an error when a design changes the page's side padding, although the page looks right in the browser. To reach into the margins, give the contents negative inline margins, as Embroidered Frieze does.
- Pair print briefs when the paper is wider than 760 CSS pixels unless the design's [arrangement](#stock-front-arrangement) says otherwise. Use the margins in `vox-agents/src/newspaper/renderer/layout.ts` so the reader and export share the same geometry.
- The browser styles the selected tab, and the game draws its own tab underline. Set `--vd-vote-background` when exported vote icons need a background; the export otherwise uses the paper color.
- Use paper, ink, and accent tokens for rules and controls, and bundle artwork for intricate motifs. Give browser ornaments an export equivalent and avoid CSS filters. For example, the inscription's fixed bottom frieze ends the exported page.
- Markup changes can be scoped to one target. E-Paper Edition pages through reports in the browser, while the game export keeps the full reports behind a numbered overview.
- Keep `.vd-headline` a block, with any topic mark positioned beside the text. A headline can contain several text and link nodes, and a grid or flex heading turns each one into its own column.
- Style figures through `vd-number`, which wraps each standalone number in story text, such as `42`, `-3`, or `12.5%`; digits joined to letters, such as `3rd`, stay unwrapped. Style names through `vd-name`, which marks both linked names and plain name spans. Shared CSS underlines only actual links in headlines, decks, bylines, and prose, so a plain name is not underlined.

## Design assets

Declare built-in images and ornaments in the design's `assetDefinitions`. The registered ID joins the design ID and local ID: Steam-Press Broadsheet's `waterfront` ornament becomes `steam-press-broadsheet.waterfront`. Overlays and saved issues refer to these IDs, so keep an ID while an existing issue still uses it.

1. Place the file under `vox-agents/newspaper/public/assets/designs/<design id>/`.
2. Give its definition a unique local ID that starts with a letter or digit and continues with letters, digits, `_`, or `-`, kind (`image` or `ornament`), an `image/…` media type, positive whole-number width and height, license, and attribution. Set `path` relative to the served reader, starting with `assets/`, such as `assets/designs/steam-press-broadsheet/harbour.png`. Omit dot segments and URL syntax.
3. Reference the registered ID in `presentation.assets.ornamentAssetId` or in an article's `image.assetId`. An article image requires `altText` and can also have a caption.
4. When packaging the approved design, run `npm run build:newspaper` from the repository root to bundle the declarations, copy the assets into `vox-agents/dist-newspaper/`, and package the sample issue.

Folios use the broadsheet family's vote icons by default. For a design's own vote marks, add the design to `folioVoteStyles` in `vox-agents/src/newspaper/renderer/assets.ts` and place four 24 px SVGs under `public/assets/designs/<design id>/`: `vote-up-neutral.svg`, `vote-up-selected.svg`, and the matching down pair. Cut-and-Paste Zine is a style exception, not a renderer family: it cycles three vote styles from `assets/families/zine/` in story order. The browser shows these marks directly and the exporter captures both states for the game.

The [asset folder readme](../../../../../vox-agents/newspaper/public/assets/ASSETS.md) maps the asset folders and their license files.
