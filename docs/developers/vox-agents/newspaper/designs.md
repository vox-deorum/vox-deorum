# Newspaper designs

A design supplies the layout, type, colors, and ornaments for the reader and game export. Its `label` names the format, such as **Steam-Press Broadsheet**, and its ID is the label in kebab case: `steam-press-broadsheet`. Its `title` is the fallback masthead, such as *The Morning Ledger*. Leave real-world proper names out of labels and modern brands and actual newspaper names out of mastheads. [Masthead rules](editorial.md#masthead-rules) can supply another title.

## Study a design

1. **Find three useful references.** Give GPT-6-Luna the design ID and current front page, or a plain sample front for a new format. Ask it to find and download real examples beside the baseline and verify that each image opens. Pick a specific artifact to guide the whole front, then find examples that clarify details such as material, lettering, and ornament. For a periodical with different cover and inside layouts, look at both. Compare the proposed format with its closest stock design: its material or layout should give it a distinct identity even in a text-only issue. Record links, credits, reuse terms, and the cues to borrow.
2. **Ask Claude Code Opus for the first study.** Give it the baseline, reference images, sample issue, and one output path. Opus draws the first SVGs and composes the page in a single offline HTML file with its fonts and art embedded. Keep the sample copy, evidence, links, and controls so each study can be compared with the baseline.
3. **Review a fresh rendering and share the HTML.** Look at ordinary, breaking, and analysis editions at 1200 and 360 pixels. Use a text-only issue to see what the frame contributes. Look at a long page for seams and repeated motifs. Share the HTML with links to the historical references. After feedback, send only the requested SVG revisions to GPT-6.2 Astra; Opus revises the composition and integrates the art.
4. **Port after approval.** Use GPT-6.2 Sol for independent production changes. Compare fresh reader screenshots with the approved HTML at both widths, checking the same artwork, framing, and text placement. Keep one writer for shared files. For a batch, give each design its own folder so the work can run in parallel.

Keep [Design decisions](#design-decisions) to the current direction and its sources. Put lessons that apply across designs in the guidelines. Keep working files and iteration history out of the guide.

### Capture design screenshots

Review a fresh screenshot during design. Save builds, automated tests, and programmatic fixes for implementation. Capture a stock layout from source with installed Edge or Chrome:

```sh
npm run newspaper:screenshots -w vox-agents -- --design steam-press-broadsheet --layout broadsheet --width 360
```

Without filters, the command captures the stock sample fronts. The default width is 1000 pixels and the command reports its output folder. It shows vote icons in the game's control positions. For a recorded issue, use a [replay PNG](replay.md#generate-examples-from-the-command-line).

## Design guidelines

- **Start with the whole artifact.** Match how the source allocates space and color before borrowing motifs. Compare the silhouette, writing field, proportions, and placement of the strongest marks at reading size. Let the material shape the navigation and divisions. Simple rules, spacing, printed labels, or incisions often fit better than a row of boxed controls. For a shared design, find an artifact from each tradition and build on traits they have in common. Identify restored or reconstructed color.
- **Give the material visible structure.** Compare the surface in each reference before making a texture. A painted board shows grain where the ground flakes away; rag paper takes a light wash and crease; newsprint can show pulp, oxidized edges, and uneven ink. Give each its own surface. Keep folds in a gutter or outside the text after the columns stack. When sheets overlap, let the cut edges, uneven gaps, and changes in paper tone show the join. Use broad tonal changes as well as small detail, and keep the copy area quiet even on long pages. Let wood grain follow each piece and continue through a cut recess at a darker tone. For an old display, study the bezel, reflections, and light on the glass while the screen is on.
- **Use a few distinctive ornaments.** Put them where they render even when stories have no art: in the title, section marks, a side, or the foot. Match the form of the source first. For a letter, study the papers, inks, spacing, and marks on actual correspondence before borrowing decoration from a book or painting. Draw hand made rules as strokes with varied pressure and ends. Give repeated story divisions a small set of forms that stay consistent when the page reflows. When the source uses painted figures, follow their silhouettes and vary their size, spacing, and placement. A carved seal can inform the shape and pressure of a topic mark; invent the mark itself. Keep a defining ornament when trimming the header.
- **Give the type the character of the artifact.** Compare a few licensed faces in the actual masthead, headlines, and body. Look for the source's stroke angle, weight, and letter shapes, and for how it changes type to signal different kinds of text. If the source uses a different script, try the Latin glyphs of a typeface made for that script. For a fixed brush nameplate, draw the actual title with the reference's stroke shapes and spacing. Check that any dry ink or wear still reads at the smallest display size. Embed only the glyph ranges the study needs. Save the strongest forms for short display text, keep body text easy to read, and check wrapping at reading size. Give local lettering a job, such as naming a publisher or marking a supplement, with a gloss where useful.
- **Keep the stories close to the top.** Use a short masthead and minimal top margin. On wide paper, arrange the ordinary front as two pairs of whole reports, read across the top pair first, then across the next. Stack them in the same order on narrow paper. Give a breaking or analysis lead the full row above paired briefs. Keep one continuous text column per story and scale title type before reducing body size. See the [families table](#families-and-designs) for formats that use a different reading order.
- **Keep controls and evidence clear.** Make tabs and votes look like part of the artifact and leave room to use them. Underline links in body or border ink; reserve red for printed accents. Use headline symbols only if the source supports them. Draw a distinct SVG per category, label each mark for accessibility, and review mixed and untagged stories at reading size. Print the issue date once where it fits; distinguish a story's observation turn from an issue turn used in its place. Skip generic taglines, standalone Sources blocks, and repeated credits. Put attribution and caveats with the evidence. For pictorial counts, keep each unit the same size and give a key, exact values, and explicit labels for missing observations.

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
| `reportPages: true` | Adds a numbered edition overview and individual report pages in the browser. Game pages keep the full reports and link to them from the overview. | E-Paper Edition |
| `storyTurn` | Places a turn in a date box, margin docket, dateline, or beside the headline or entry. A dateline uses the issue turn if the observation turn is missing and labels it accordingly. | Stargazer’s Almanack, Courier Slips, Quayside Ledger, Telegram Form, Teletext Screen |
| `registerEntries` | Splits a story into a heading cell and an account cell; `pageLayouts` limits it to some page layouts, `briefsOnly` to briefs. | Telegram Form |
| `briefHeadingCell: true` | Groups a brief's headline and observation turn with its printed address. | Teletext Screen |
| `evidenceFirst: true` | Puts an analysis lead's evidence before its text. | Pictogram Bulletin |
| `evidenceMarks: "crates"` | Shows comparable lead percentages as equal units of ten, with partial units, exact values, and a key. | Pictogram Bulletin |
| `evidenceMarks: "bars"` | Shows comparable lead percentages as scaled bars alongside their exact values. Missing observations have no filled bar. | Scented Court Letters, Imperial Purple Codex, Serpent Runestone, Winter Count Hide, Stamped Bark Cloth, Embroidered Frieze, Pink Market Sheet, Woodcut Tidings, Constructivist Journal |
| `evidenceMarks: "dots"` | Plots comparable percentages on a shared scale in table order. An open ring marks a missing observation. The table carries the actual values and labels. | Caravan Manuscript |
| `leadCover` | Turns the lead image into cover art: `image-first` above the copy, `side-panel` beside a copy panel. | Glossy Photo Weekly, Brocade Picture News |
| `mastheadImprint` | `issue` adds the cutoff label as an issue line; `edition` adds the edition number and the cutoff unless the date is printed elsewhere; `returns` puts numbered section tabs and the cutoff in boxes beside the title. The editor records an edition number only for `edition` designs. | Coffeehouse Half-Sheet, Steam-Press Broadsheet, Brocade Picture News, Hawker’s Handbill, E-Paper Edition, Union Press Weekly, Pink Market Sheet, Brazilian Lithographic Weekly |
| `mastheadDate` | Adds the cutoff date to the masthead register (`register`) or the title (`title`). | Painted Procession Panel, Wax Dispatch Tablet, Scented Court Letters, Imperial Purple Codex, Winter Count Hide, Stamped Bark Cloth, Illuminated Town Book, Serpent Runestone, Embroidered Frieze, Caravan Manuscript, Courier Slips, Woodcut Tidings, Quayside Ledger, Coffeehouse Half-Sheet, Stargazer’s Almanack, Voyager’s Chart, Ottoman Official Gazette, Constructivist Journal, Zulu Letterpress Weekly, Central Daily Press |
| `mastheadNameplate` | Prints the ornament as the masthead for the named title, with a running title and optional gloss in the date register. The artwork can have its own lettering and language. Custom titles appear as text. | Zulu Letterpress Weekly, Central Daily Press |
| `titleOrnamentBefore` | Sets the words a masthead ornament should appear before. If the words are absent, the ornament goes below the title. | Quayside Ledger |
| `sectionCatchword: true` | Prints a control at the foot of the page that opens the next section. | Coffeehouse Half-Sheet |
| `dispatchFields: true` | Prints an office filing box at the masthead and puts the turn, message number, and word count above each dispatch. | Telegram Form |
| `mastheadLegend` | Adds a printed label with its language and an English gloss. Use `placement: "masthead"` to keep the label with the title when the date is in the register. | Brocade Picture News, Woodcut Tidings, Ottoman Official Gazette |
| `storyOrder: "observed-turn"` | Puts the lead first, then stories by observation turn, with undated stories last. | Stargazer’s Almanack |
| `frontStacks: true` | Flows the ordinary front down two stacks before crossing the gutter. | Asymmetric Grid |
| `storyGrouping: "leaves"` | Puts the lead on its own leaf and pairs briefs on leaves with a stitch between. | Bound Palm Leaves |
| `storyGrouping: "film-strips"` | Pairs briefs on numbered strips and puts lead evidence in its own frame. | Darkroom Contact Sheet |
| `overlay: "cotton-cords"` | Draws hanging cotton cords over the publication. | Knotted Cord Account |
| `overlay: "serpent-stone"` | Fits one painted stone face behind the masthead and active page. | Serpent Runestone |
| `overlay: "tanned-hide"` | Fits an irregular hide and its painted marks around the masthead and active page. | Winter Count Hide |
| `overlay: "bark-cloth"` | Draws a continuous fibrous sheet with a printed shoulder and a worn hem. | Stamped Bark Cloth |

When a new template needs markup that no option produces, add an option to the schema in `design-rendering.ts` and to the reader. Name it for the behavior, not the design. Reuse an existing option when one fits instead of checking a design ID in `story.ts` or `mount.ts`.

For headline marks and feed accounts, tag priority is military, congress, science, religion, culture, trade, economy, cities, domestic, international, and politics. The older `foreign` tag counts as international.

## Families and designs

A family supplies shared reader markup. The catalogue below identifies each stock design and points to its reference or design direction.

| Stock design | Family |
| --- | --- |
| [Forum Bronze](#forum-bronze) (`forum-bronze`) | `inscription` |
| [Painted Procession Panel](#painted-procession-panel) (`painted-procession-panel`) | `folio` |
| [Wax Dispatch Tablet](#wax-dispatch-tablet) (`wax-dispatch-tablet`) | `folio` |
| [Cracked Oracle Shell](#cracked-oracle-shell) (`cracked-oracle-shell`) | `folio` |
| [Cuneiform Tablet](#cuneiform-tablet) (`cuneiform-tablet`) | `folio` |
| [Winged-Sun Papyrus](#winged-sun-papyrus) (`winged-sun-papyrus`) | `folio` |
| [Scented Court Letters](#scented-court-letters) (`scented-court-letters`) | `folio` |
| [Bound Palm Leaves](#bound-palm-leaves) (`bound-palm-leaves`) | `folio` |
| [Painted Screenfold](#painted-screenfold) (`painted-screenfold`) | `folio` |
| [Knotted Cord Account](#knotted-cord-account) (`knotted-cord-account`) | `folio` |
| [Winter Count Hide](#winter-count-hide) (`winter-count-hide`) | `folio` |
| [Stamped Bark Cloth](#stamped-bark-cloth) (`stamped-bark-cloth`) | `folio` |
| [Serpent Runestone](#serpent-runestone) (`serpent-runestone`) | `folio` |
| [Imperial Purple Codex](#imperial-purple-codex) (`imperial-purple-codex`) | `folio` |
| [Illuminated Town Book](#illuminated-town-book) (`illuminated-town-book`) | `folio` |
| [Embroidered Frieze](#embroidered-frieze) (`embroidered-frieze`) | `folio` |
| [Caravan Manuscript](#caravan-manuscript) (`caravan-manuscript`) | `folio` |
| [Courier Slips](#courier-slips) (`courier-slips`) | `folio` |
| [Woodcut Tidings](#woodcut-tidings) (`woodcut-tidings`) | `folio` |
| [Quayside Ledger](#quayside-ledger) (`quayside-ledger`) | `folio` |
| [Coffeehouse Half-Sheet](#coffeehouse-half-sheet) (`coffeehouse-half-sheet`) | `folio` |
| [Stargazer’s Almanack](#stargazers-almanack) (`stargazers-almanack`) | `folio` |
| [Voyager’s Chart](#voyagers-chart) (`voyagers-chart`) | `folio` |
| [Steam-Press Broadsheet](#steam-press-broadsheet) (`steam-press-broadsheet`) | `broadsheet` |
| [Ottoman Official Gazette](#ottoman-official-gazette) (`ottoman-official-gazette`) | `folio` |
| [Brocade Picture News](#brocade-picture-news) (`brocade-picture-news`) | `folio` |
| [Hawker’s Handbill](#hawkers-handbill) (`hawkers-handbill`) | `folio` |
| [Brazilian Lithographic Weekly](#brazilian-lithographic-weekly) (`brazilian-lithographic-weekly`) | `folio` |
| [Zulu Letterpress Weekly](#zulu-letterpress-weekly) (`zulu-letterpress-weekly`) | `folio` |
| [Central Daily Press](#central-daily-press) (`central-daily-press`) | `folio` |
| [Evening Extra](#evening-extra) (`evening-extra`) | `folio` |
| [Union Press Weekly](#union-press-weekly) (`union-press-weekly`) | `folio` |
| [Pink Market Sheet](#pink-market-sheet) (`pink-market-sheet`) | `folio` |
| [Tendril Monthly](#tendril-monthly) (`tendril-monthly`) | `folio` |
| [Telegram Form](#telegram-form) (`telegram-form`) | `folio` |
| [Sunday Funnies](#sunday-funnies) (`sunday-funnies`) | `folio` |
| [Pictogram Bulletin](#pictogram-bulletin) (`pictogram-bulletin`) | `folio` |
| [Constructivist Journal](#constructivist-journal) (`constructivist-journal`) | `folio` |
| [Glossy Photo Weekly](#glossy-photo-weekly) (`glossy-photo-weekly`) | `folio` |
| [Asymmetric Grid](#asymmetric-grid) (`asymmetric-grid`) | `folio` |
| [Darkroom Contact Sheet](#darkroom-contact-sheet) (`darkroom-contact-sheet`) | `folio` |
| [Cut-and-Paste Zine](#cut-and-paste-zine) (`cut-and-paste-zine`) | `folio` |
| [Teletext Screen](#teletext-screen) (`teletext-screen`) | `folio` |
| [Mission Console](#mission-console) (`mission-console`) | `folio` |
| [Endless Scroll](#endless-scroll) (`endless-scroll`) | `feed` |
| [E-Paper Edition](#e-paper-edition) (`epaper-edition`) | `folio` |

## Which design runs

Once there are enough stories to publish, the editor draws among designs with positive weight, a printable fallback title, and an eligible layout for the edition. An eligible design competes when its weight is at least half the strongest one. A competitive design stays for its first three published issues, then joins a weighted draw at each check. After six issues, the next draw leaves it out if another competitive design is eligible. Skipped checks do not advance the run.

Use `when` to rule out a format that would be out of place. Knotted Cord Account, for example, fits the South American civs from Ancient through Renaissance, with extra weight for The Inca. Keep a general option for each era and a fallback if the era is missing. Compare choices across civs with the catalogue audit, and use `designSelection` in the [CLI replay audit](replay.md#iterate-on-a-rule-or-overlay) to see what happened in a recorded game.

The [editor](editorial.md#pages-and-designs) fills the front with four briefs and an optional lead, and each section with 2 or 4 briefs and an optional lead. Layouts choose how those stories look. Breaking layouts are for the front only. Each design needs an unconditional ordinary and breaking layout with positive constant weights. Stock designs offer ordinary, breaking, and analysis layouts. A breaking page emphasizes the lead. Most analysis layouts put evidence beside the story on wide sheets and below it on narrow sheets. Resizing rearranges the same articles.

### Audit coverage by civilization and era

From the repository root with workspace dependencies installed, build MCP with `npm run build -w mcp-server`, then run:

```sh
npm run newspaper:audit-designs
npm run --silent newspaper:audit-designs -- --json
```

The report shows which civs have few choices, which designs fall below the draw cutoff, and which groups get choices that a generic civ cannot draw or gets at a lower weight. The JSON includes each eligible design's raw and draw weights by civ and era. Add `--breaking` to check a breaking front instead of a regular one. The audit uses the stock catalogue and a synthetic opening issue with a known civ, no ideology, and no game events or prior issues, so it measures the draw pool. Use replay to study publication frequency and mastheads.

## Design assets

Declare built-in images and ornaments in the design's `assetDefinitions`. The registered ID joins the design and local IDs: Steam-Press Broadsheet's `harbour` becomes `steam-press-broadsheet.harbour`. Overlays and saved issues refer to these bundled IDs, so keep an ID while an existing issue still uses it.

1. Place the file under `vox-agents/newspaper/public/assets/designs/<design id>/`.
2. Give its definition a unique local ID, kind (`image` or `ornament`), media type, dimensions, license, and attribution. Set `path` to a relative path starting with `assets/`, such as `assets/designs/steam-press-broadsheet/harbour.png`. Omit dot segments and URL syntax.
3. Reference the registered ID in `presentation.assets.ornamentAssetId` or in an article's `image.assetId`. An article image requires `altText` and can also have a caption.
4. When packaging the approved design, run `npm run build:newspaper -w vox-agents` to bundle the declarations and copy the assets.

## Design decisions

These notes record the references and visual direction for each design. A proposed direction is still under study. Credits and reuse terms apply to the reference images.

### Cuneiform Tablet

Source: the British Museum's [Babylonian Chronicle tablets](https://artsandculture.google.com/asset/the-life-and-times-of-nebuchadnezzar-ii/6AFSiGg9EQkQ7Q?hl=en), with an uneven clay rim and pressed wedges.

- One clay surface spans the header and stories, so the page reads as a single tablet.
- A scored rule crosses each pair of briefs, the way the chronicle divides its entries.
- Each of the 11 news categories has its own pressed wedge sign, with a subdued fallback for untagged stories. Small sign clusters flank the masthead and footer stamps without adding a row, which keeps the masthead short.

### Winged-Sun Papyrus

Source: [the Met's facsimile of Nakht's offering chapel](https://www.metmuseum.org/art/collection/search/548438), with lotus friezes and stacked painted registers.

- A pale plaster wash carries stacked bands in the chapel's limited pigments: teal, terracotta, and ochre.
- A lotus frieze, painted columns between brief pairs, and a winged sun beside the title. The masthead takes one row at game width.
- Each headline has a painted topic mark, such as a house for domestic news or a riverboat for trade. Untagged headlines get a lotus.

### Cracked Oracle Shell

Source: [the Smithsonian's inscribed turtle plastron](https://asia-archive.si.edu/object/F1985.35/).

- One continuous bone surface sits behind the header and stories, with uneven shoulders, a broken foot, and incised seams.
- The incised signs use a subset of [Peichao Qin's Oracular typeface](https://oracular.azurewebsites.net/glyphs/download). Its license is in `vox-agents/newspaper/public/assets/licenses/oracular-OFL.txt`. The news icons are SVG glyph outlines.

### Forum Bronze

Source: [the Met's Roman votive tablet](https://www.metmuseum.org/art/collection/search/251144), with a winged plaque, fastening holes, and patina.

- A pale tinned writing plate with punched rules and a cord between rows.
- Votes are flat plus and minus marks incised into the plate, with a darker mark for a selected vote, so the controls belong to the bronze.
- Each news category has its own inlaid sign.

### Wax Dispatch Tablet

For Ancient and Classical Rome, give paired reports two recessed writing fields in an open wooden diptych. Fine, uneven growth lines run along each leaf and continue into the darker recess. The binding holes sit at the inner edges. A lead gets its own wide leaf; on a narrow screen the leaves stack in reading order. Set the incised masthead in [Cinzel](https://github.com/NDISCOVER/Cinzel), whose square capitals draw on Roman monumental inscriptions, and keep the reports in Alegreya.

The [British Museum diptych](https://www.britishmuseum.org/collection/object/Y_EA29527) shows how the leaves join. London Museum's [fragment with wax](https://www.londonmuseum.org.uk/collections/v/object-754949/writing-tablet/) and [single leaf](https://www.londonmuseum.org.uk/collections/v/object-26583/writing-tablet/) show the depth of a recess and the placement of scratches and binding holes. The grain and wear are original artwork.

### Bound Palm Leaves

The template takes the painted rosettes, red ruling, and worn edges of the [Met's Bengal palm leaf folio](https://www.metmuseum.org/art/collection/search/74850), and its binding from these sources:

| Source | What to look at | Credit |
| --- | --- | --- |
| [Tropenmuseum, TMnr 0-440](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Handschrift_op_112_vellen_lontar_met_versierde_houten_schutbladen_TMnr_0-440.jpg) | Dark leaf edges, decorated boards, and cord loops. | CC BY-SA 3.0 |
| [Tropenmuseum, TMnr 1345-3](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Wajangfiguren_op_tien_vellen_lontarblad_met_bamboe_schutbladen_TMnr_1345-3.jpg) | A bamboo cover tied over thin illustrated leaves. | CC BY-SA 3.0 |
| [Rijksmuseum, RP-T-1993-238(R)](https://commons.wikimedia.org/wiki/File:Twee_panelen_met_Krishna_en_Radha_in_gesprek,_in_het_rechterpaneel_viervoudig_naast_elkaar_gezet_als_een_fries,_RP-T-1993-238%28R%29.jpg) | A chipped painted folio from Odisha, with trees and red dividers. | Public domain |

- Each pair of briefs shares one leaf, and a lead has its own leaf (`storyGrouping: "leaves"`).
- A central cord ties the cover and leaves together. A painted tree and a lotus mark the binding holes; at 360 px those panels become horizontal dividers.
- Votes use the shared symbols inside etched outlines.

### Painted Screenfold

| Source | What to look at | Credit |
| --- | --- | --- |
| [Dresden Codex, page 21](https://www.loc.gov/resource/gdcwdl.wdl_11621/?sp=21&st=image), Maya, c. 1200 to 1250 | Thin red ruling, black brush outlines, and paint worn off the pale writing surface. Start here for surface and brushwork. | Maya scribe, held by the Saxon State and University Library. [Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Dresden_Codex_21.png) |
| [Codex Borgia, page 54](https://digi.vatlib.it/view/MSS_Borg.mess.1), pre-Columbian | Narrow red paths and dotted cells separating blocks of yellow, red, and black paint. | Unknown artist, 1898 facsimile via FAMSI. [Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Codex_Borgia_page_54.jpg) |
| [Tonindeye (Zouche-Nuttall) Codex](https://commons.wikimedia.org/wiki/File:Codex_Zouche-Nuttall_01.jpg), Postclassic Mixtec, open | How the folds carry painted panels around a bend. | Michel wal's British Museum photograph, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |

- Brush signs and red ruling carry the design on text-only issues. The left margin groups signs in dense clusters, while the right mixes open spacing, upright counts, and ochre forms. The two margins crop inward at phone width to keep the outer marks legible and give the text room.
- A short masthead shares the top with painted tabs when it fits. The browser fills the active tab in vermilion. Irregular red rules and a narrow fold separate news registers; the bottom has no decorative band.
- The headline icons and margin signs are original drawings. The marks suggest Dresden's brushwork without assigning meanings to historical glyphs.

### Knotted Cord Account

| Source | What to look at | Credit and reuse |
| --- | --- | --- |
| [Inka khipu, National Museum of the American Indian, 14/3866](https://americanindian.si.edu/exhibitions/infinityofnations/andes/143866.html) | Groups of different lengths hanging from one irregular carrier cord. | [Personal or classroom use](https://americanindian.si.edu/explore/collections/archive/digital-image-requests) |
| [Maxwell Museum of Anthropology, MMA 2000.6.1](https://maxwellmuseum.unm.edu/maxwell-at-home/objects/object-monday-inka-khipu) | Wrapped knots and red and green strands. | [Permission needed to reproduce](https://maxwellmuseum.unm.edu/about/frequently-asked-questions) |
| [British Museum, Am1937,0213.84](https://www.britishmuseum.org/collection/object/E_Am1937-0213-84) | Pale and dark fibers twisted into one cord, with a worn knot. | Unverified |

- Stories hang from one cotton carrier drawn over the whole page (`overlay: "cotton-cords"`). Long knots mark headlines, short knots mark paragraphs, and a thinner branch ties off an earlier report.
- At 360 px the cords share one gutter and peel away as each story ends. With a full-width lead on wide paper, a side cord branches below the lead to carry the right-hand briefs and keep the copy clear.
- A snapped stub marks a missing record in the analysis ledger.
- These conventions are invented for Vox Deorum rather than read from khipu. Because of the reuse terms, the cords and marks are drawn from scratch and the photos are not shipped.

### Scented Court Letters

The design draws on features shared by Chinese, Japanese, and Korean court papers: uncoated sheets, open margins, dark brush ink, and vermilion seals. China, Japan, and Korea get the same selection weight and fallback title.

| Source | What to look at |
| --- | --- |
| [Qing Grand Secretariat records](https://museum.sinica.edu.tw/en/exhibitions/32/), Academia Sinica | Dark writing and a square vermilion impression on a warm sheet with open margins. |
| [Fujiwara no Yukinari's letter, 1020](https://emuseum.nich.go.jp/detail?content_base_id=101325&content_part_id=001&content_pict_id=001&langId=en), Tokyo National Museum | Brush pressure and deliberate gaps in the writing. |
| [Kim Su-yeon's royal certificate, 1434](https://archives.go.kr/next/newmanager/archivesRestoreSupport04.do?detail_no=1), National Archives of Korea | Loose fibers, broad gaps around the writing, and a square red impression on the worn paper. |

One quiet writing field keeps the fibers visible around the ink. [Yuji Mai](https://github.com/Kinutafontfactory/Yuji) gives the English masthead its brush shapes, [New Tegomin](https://github.com/nagamaki008/NewTegomin) sets the section names, and Kaisei Tokumin carries the reports. The paired headlines start at slightly different heights. Each topic seal holds one shared traditional character, such as 商 for trade or 內 for domestic news. These are original category marks with a slight break in the color where a stamp would meet the fibers, as in [Takeda Shingen's 1546 letter](https://dl.ndl.go.jp/view/prepareDownload?contentNo=1&itemId=info%3Andljp%2Fpid%2F11481262).

### Winter Count Hide

These three objects are held by the National Museum of the American Indian. The [Smithsonian's image terms](https://www.si.edu/termsofuse) apply to the photographs.

| Source | What to look at |
| --- | --- |
| [Lone Dog's winter count](https://americanindian.si.edu/collections-search/object/NMAI_11377), Yanktonai Dakota | Spaced painted marks wind inward on one irregular buffalo hide. |
| [Winter count attributed to Long Soldier](https://americanindian.si.edu/collections-search/object/NMAI_125731), Hunkpapa Lakota | Rows of distinct small marks follow one another on a long cloth. |
| [Lakota winter count on cotton canvas](https://americanindian.si.edu/collections-search/object/NMAI_131477) | The marks shift in scale and color. Wear affects the whole surface, with a quieter center. |

An irregular tanned hide carries stains along its flanks and scuffs around the rim. The upper shoulder shows above the first line of writing. Original painted figures gather in loose groups of different sizes and directions. Alegreya gives the headlines a handworked weight; Vollkorn keeps the reports readable. The new figures carry no assigned historical meanings.

### Stamped Bark Cloth

These Tongan ngatu references are from the Museum of New Zealand Te Papa Tongarewa, which marks the images as all rights reserved.

| Source | What to look at |
| --- | --- |
| [Mafi and ’Anau Latu's *Ngatu fuatanga*](https://collections.tepapa.govt.nz/object/329697), 1983 | Joined lengths of beaten *hiapo* bark, a rubbed pattern over a *kupesi* tablet, and overpainted plants. |
| [*Ngatu*, maker unknown](https://collections.tepapa.govt.nz/object/83325), possibly 1932 | Panel boundaries, changes in print pressure, and different marks in adjacent sections. |
| [*Ngatu ‘uli*](https://collections.tepapa.govt.nz/object/529405), 1990 | Soot-dark overpainting stops at a pale outer register. |

The fibers and stains of one piece of ngatu continue past the writing and through the uneven print. A dark rubbed shoulder holds the Alegreya masthead, and a lighter, worn hem closes the sheet. Changes in dye pressure and abrasion show how the marks meet the cloth. Vollkorn carries the reports between ruled pairs.

### Serpent Runestone

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [Original large Jelling stone](https://commons.wikimedia.org/wiki/File:Jelling,_viking_stone,_July_2015.jpg) | Szilas, CC0 1.0. | Weathering, irregular stone shoulders, and carved bands that change direction with the face. |
| [Painted Jelling reconstruction](https://commons.wikimedia.org/wiki/File:The_Jelling_Stone_-_VIKING_exhibition_at_the_National_Museum_of_Denmark_-_Photo_The_National_Museum_of_Denmark_(9084035770).jpg), 2013 | National Museum of Denmark, CC BY-SA 2.0. | Strong blue, red, and ochre follow carved bands and fill broad areas. |
| [U 11 at Hovgården, close view](https://commons.wikimedia.org/wiki/File:U_11,_Adels%C3%B6_(imposing).jpg) | Berig, CC BY 2.5. | The surrounding serpent band loops across a weathered face. Modern red paint makes its course visible. |

The painted reconstruction supplies the blue field, red serpent band, and ochre knots. One SVG bends the serpent over the shoulder, around the writing, and into the knot above the bare foot. Almendra SC gives the title and headlines sharply cut Latin forms; Literata carries the reports. The artwork is original and avoids copying runic passages.

### Imperial Purple Codex

| Source | Credit | What to look at |
| --- | --- | --- |
| [Rossano Gospels, folio 8v](https://commons.wikimedia.org/wiki/File:RossanoGospelsFolio8vChristBeforePilate.jpg) | Rossano Gospels, sixth century; public domain. | Muted rose-purple parchment, compact writing bands, and groups of draped figures. |
| [Sinope Gospels, folio 10v](https://commons.wikimedia.org/wiki/File:Sinopensis_f10v_detail.jpg) | Bibliothèque nationale de France; public domain. | Abraded dye, thin garment highlights, and small groups of figures sharing one ground. |
| [Vienna Genesis, Deluge](https://commons.wikimedia.org/wiki/File:ViennaGenesisPict3Deluge.jpg) | Austrian National Library; public domain. | A clear division between the writing and the miniature, with aged silver lettering and quiet margins. |

A single mauve parchment leaf keeps its binding fold and wear outside the columns. Uncial Antiqua gives the short headings rounded Latin forms, with gold initials above the silver Gentium Book Plus text. Original draped figures share a painted ground at the foot, below the writing. Two groups remain visible on a narrow page.

### Illuminated Town Book

These civic manuscripts show how scribes used colored initials and ruled space to organize public records.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Toulouse Capitouls register, 1375–1400](https://ica.themorgan.org/manuscript/128485) | The Morgan Library & Museum, MS M.717, fol. 1r. | Red and blue paragraph marks in tightly ruled entries, with illumination concentrated in the margin. |
| [Customary laws of Paternò, 1405](https://images.museumwnf.org/full/sharing_history/sh_partners/it_01_b/3.jpg) | Archivio di Stato di Catania, via Museum With No Frontiers. Reuse terms are not stated on the image. | A large colored initial introduces the text; smaller initials and red lettering separate the entries. |
| [Endres Tucher’s town building office book, 1464–1475](https://www.uni-bamberg.de/presse/pm/artikel/ausstellung-im-germanischen-nationalmuseum/) | Germanisches Nationalmuseum, on loan from the Paul Wolfgang Merkel Family Foundation. | A large blue and red initial, broad writing margins, and red rubrics in a working administrative manuscript. |

Use blackletter for the short title and Cardo for the running text. Frame the opening initial, then use simpler blue and red capitals and paragraph marks for later entries. A painted gilt vine on the left and a lighter red pen trail on the right carry the illumination down the sheet. Keep both visible on phones. Let the margins carry the stronger wear and keep the parchment quieter under the text. A small balance device identifies the register; ruled accounts align the figures on analysis pages.

### Embroidered Frieze

Put the stories on one linen field between stitched animal borders. Draw the procession in ochre, faded red, and dark wool so the stitches follow the figures. Use Almendra SC for the masthead, headlines, and short labels, echoing the open forms of the embroidered Latin captions. Use Gentium Book Plus for the reports and colored stitches for the analysis bars. The [Bayeux panorama](https://commons.wikimedia.org/wiki/File:Tapisserie_de_Bayeux_31109.jpg) shows the proportions, the [stitch detail](https://commons.wikimedia.org/wiki/File:Tapestry_by_unknown_weaver_-_The_Bayeux_Tapestry_(detail)_-_WGA24163.jpg) shows how thread fills a shape, and the [coronation panel](https://commons.wikimedia.org/wiki/File:Bayeux_Tapestry_scene29-30-31_Harold_coronation.jpg) shows how captions share the field with the sewn borders.

### Caravan Manuscript

Draw from the Mamma Haidara Library folios in the Library of Congress collection for [writing and edge wear](https://www.loc.gov/resource/gdcwdl.wdl_00030/?sp=5), [marginal glosses](https://www.loc.gov/exhibits/mali/mali-exhibit.html), and [annotated diagrams](https://www.loc.gov/exhibits/mali/mali-exhibit.html#obj1).

Vary the depth of losses around one continuous sheet, with darker wear around the larger tears. Use [Charm](https://github.com/google/fonts/tree/main/ofl/charm) for the title and margin notes, [Fondamento](https://github.com/google/fonts/tree/main/ofl/fondamento) for headlines, and Vollkorn for the reports. Put section tabs and the issue turn in the wide margin and set off the breaking lead with a red pen stroke. In analysis, use the margin for the evidence table and plot the observations as separate dots, with an open ring for a missing value. Let the register and evidence move into the reading column on narrow screens.

### Courier Slips

Mount each report on a thin paper slip with its own cut edge and observation turn. The left slips tuck under the central guard, while the right slips overlap it. Different paper tones, curved edges, and staggered ends make the join visible. Keep the seam outside the writing, drop it when the reports stack, and give the lead a wide slip.

The Royal Asiatic Society's [Mughal Akhbarat volume](https://royalasiaticcollections.org/aurangzib_3-4_8-15_17_20-22/), PDF pages 7, 8, and 10, shows the joins and how sloped Shikastah hands and uneven strokes group the reports. Use Estonia for the rising masthead, Charm for headings and dockets, and Literata for the reports. Vary the length, pressure, and ends of penned divisions. Leave some slip edges to do the work on their own, and leave out later archive stamps.

### Woodcut Tidings

The three German-language broadsides are from the Wickiana collection at Zentralbibliothek Zürich, with a Public Domain Mark.

| Source | What to look at |
| --- | --- |
| [Hans Glaser’s Nuremberg news sheet, 1561](https://www.e-manuscripta.ch/zuzneb/content/titleinfo/2723858) | A large hand-colored woodcut, worn sheet edges, and closely set text. |
| [Jakob Kündig’s *Nüwe Zyttung*, 1550](https://www.e-manuscripta.ch/zuzneb/content/titleinfo/2725665) | A blackletter title over a strong cut, with an enlarged opening initial and a visible fold across the sheet. |
| [Hans Moser’s *Ein wunderbarliche Geschicht*, 1573](https://www.e-manuscripta.ch/zuzneb/wick/content/titleinfo/2724313) | A headline and cut organize a sheet of narrow, dense text columns. |

Carry the block print into the vine frame and masthead so the sheet still reads without a story illustration. A hand-colored sun and a crescent moon flank the blackletter title. Their carved faces and hatching echo the 1550 and 1561 prints. Use Cardo for prose, a carved ground behind the opening initial, and subdued chain lines, fibers, and a soft fold on the laid rag paper. The German issue label belongs on the issue rule with the tabs and date.

### Quayside Ledger

Shipping papers mark places, dates, and numeric returns with compact type and rules. The historical prints are in the public domain; the scans are from the named archives.

| Source | Credit | What to look at |
| --- | --- | --- |
| [*The Universal Asylum, and Columbian Magazine*, September 1791](https://tile.loc.gov/storage-services/service/sgp/sgpbatches/batch_dlc_himalayan_ver02/data/sn83030483/print/1791092101/0003.pdf) | Library of Congress. | The Marine List names the port before listing its arrivals. |
| [*Shipping and Commercial List*, January 26, 1816](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18160126.pdf#page=1) | FRASER, Federal Reserve Bank of St. Louis. | A compact masthead and issue line over narrative notices and dense arrival and clearance lists. |
| [*Shipping and Commercial List*, August 17, 1819](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18190817.pdf#page=1) | FRASER, Federal Reserve Bank of St. Louis. | The almanac and Marine List sit below the issue line. The [second page](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18190817.pdf#page=2) shows how quotation tables align their figures. |

Put a small ship cut inside the Bodoni masthead and use Caslon on quiet cream paper for the prose. Follow the 1791 page with a fine upright rule through the center, short centered cutoffs between reports, and double rules between sections. Set story topics in capitals and print the recorded turn in the dateline. Use a labeled issue turn where there is no observation turn. Align figures in the returns and keep missing observations explicit.

### Coffeehouse Half-Sheet

These public-domain issue scans are from the Internet Archive periodicals collection.

| Source | What to look at |
| --- | --- |
| [*The Daily Courant*, March 11, 1702](https://archive.org/details/sim_daily-courant_1702-03-11_1) | Large title over a ruled date and a pronounced opening initial. |
| [*The Spectator*, March 19, 1711](https://archive.org/details/sim_spectator-1711_1711-03-19_1-8_16) | Roman issue number in the corner, a prominent title, and dense setting for an essay. |
| [*The Spectator*, April 12, 1711](https://archive.org/details/sim_spectator-1711_1711-04-12_1-8_37) | The rules and italic date line make a clear break between the title and the first paragraph. |

Use [IM Fell English](https://github.com/google/fonts/tree/main/ofl/imfellenglish) for the mixed-case masthead, running text, and italic date. Keep the issue number in the corner and give the date a clear spot between the two masthead rules. Set the copy flush left so word spacing stays even. A drop initial opens the first report, and the catchword at the foot opens the next section. A light fold and laid paper carry the half-sheet character.

### Stargazer’s Almanack

Benjamin Banneker’s [*Almanack and Ephemeris for 1793*](https://nmaahc.si.edu/object/nmaahc_2014.63.31) was printed by Joseph Crukshank on folded and stitched paper. The Smithsonian National Museum of African American History and Culture lists no known copyright restrictions on accession 2014.63.31.

| Source | What to look at |
| --- | --- |
| [Calendar and ephemeris leaf](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_005) | A spaced month heading above close date columns and a narrow table of planetary positions. |
| [Peace-Office essay](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_008) | A plain prose setting with a small capital opening and a strong heading rule. |
| [Virginia court notices](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_012) | Close serif type with outer paper edges still visible. |

Set the title and cutoff together like the month heading. Use [Libre Baskerville](https://github.com/google/fonts/tree/main/ofl/librebaskerville) for the sturdy book type and lining figures, and IM Fell English for the smaller labels. Short lengths of rule and a slim gutter labeled **Turn** carry the calendar grid into the four reports. A stitch and a narrow printed border identify the booklet from the edges. Reserve tables for data the game actually observed.

### Steam-Press Broadsheet

These Library of Congress Prints and Photographs Division scans informed the redesign. They have no known restrictions on publication.

| Source | What to look at |
| --- | --- |
| [*The Illustrated London News*, first issue, 14 May 1842](https://www.loc.gov/pictures/item/95514551/) | An engraved skyline integrated with the title, one issue line, and modest report headings over tightly ruled columns. |
| [*Frank Leslie's Illustrated Newspaper*, 19 November 1859](https://www.loc.gov/item/2007683549/) | A main engraving with type set close around it. The portrait follows Martin M. Lawrence's photograph. |
| [*How Illustrated Newspapers Are Made*, 2 August 1856](https://www.loc.gov/pictures/item/98510934/) | Hatched shadows and small cuts inserted within columns. |

- Keep the original waterfront engraving and blackletter title from the first study. They read as one masthead at game width. On a phone, the title sits just above the full engraving. The plainer Roman masthead took away too much of the newspaper's character.
- Keep the compact arrangement: one ruled line for issue details and section tabs when they fit, Bodoni headlines, and closely set Caslon copy. Rules divide the reports without category icons. In a wide ordinary issue, a broad lead shares the first row with a brief; later briefs pair evenly. Breaking and analysis leads take the full row.
- The masthead is permanent, so the paper keeps its character even when the issue has no story engravings. An optional engraving sits close to the story with a thin double rule around it.

### Brocade Picture News

The template draws on Utagawa Yoshiiku's color woodblock supplements to *Tokyo Nichi Nichi Shinbun*. The references are from the Lavenberg Collection of Japanese Prints at the University of Oregon. The template uses original drawings; reuse terms for the scans are unconfirmed.

| Source | What to look at |
| --- | --- |
| [*Showing the Flag*, no. 849, 1874](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/showing-the-flag.html) | A cream title ribbon held by two figures, a smaller folded panel for the issue number, and a strong red border. |
| [*Man Ousts His Wife and Her Lover*, no. 940, 1875](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/man-ousts-his-wife-and-her-lover.html) | Roof lines and changes of color make room for the writing among the figures on a single printed surface. |
| [*Granddaughter-In-Law*, no. 838, 1874](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/grand-daughter-in-law.html) | Bold patterns and outlines distinguish overlapping shapes, with fine lettering in the open field. |

- The folded title ribbon, hanging issue slip, and small winged bearers appear on every issue. The bearers follow the bent poses and fine feather lines of the prints. When a story has its own illustration, it shares the printed surface with the copy.
- The vermilion frame uses overlapping strokes with uneven edges and grain running along each pass. Breaking news gets a broad, centered lead above the unequal pairs of briefs. Tapered rules separate the briefs. The tab ink stays inside a complete keyline, with indigo selection in the browser.
- The ribbon tail reads 錦繪新聞 (illustrated brocade news) from right to left. The publisher's slip at the foot reads 版元. These marks use a six-character subset of [Noto Serif JP](https://github.com/notofonts/noto-cjk/tree/main/Serif), bundled under the SIL Open Font License.

### Hawker’s Handbill

The template draws on Mexican street sheets printed by Antonio Vanegas Arroyo and illustrated by José Guadalupe Posada. These three scans from The Met are marked public domain.

| Source | What to look at |
| --- | --- |
| [*Gaceta Callejera*, no. 7, 1893](https://www.metmuseum.org/art/collection/search/729891) | A tall, condensed, slanted masthead, a small date and issue line, and thick rules interrupted by gaps in the ink. |
| [*Dialogue between Concepcion and Mateana*, 1903](https://www.metmuseum.org/art/collection/search/717914) | Several widths of display type above dense dialogue, with short Spanish lines set in the gutter and along the sides. |
| [*Gran cometa y quemazón* and *La Paloma Azul*, ca. 1899](https://www.metmuseum.org/art/collection/search/717634) | Contrasting frames divide one sheet into two subjects. The pink comes from the paper stock and the lettering stays dark. |

- A tall, condensed, slanted masthead sits on pink stock with broken black rules. A heavy open bracket and a vine border frame the first pair of notices. Plainer rules and different headline styles distinguish the later notices. The type and rules carry the sheet when there is no story illustration.
- *Hoja volante de la plaza* shares the issue line with the turn and edition number. *Avisos* marks the start of the notices. The hawker's cry, *¡A centavo la hoja!*, runs in the wide gutter and returns beside the printer's imprint at the foot. News and navigation stay in English.

### Evening Extra

Evening Extra draws on three front pages of *The Evening World* from the Library of Congress's Chronicling America collection. The New York Public Library supplied these public domain issues. The monochrome scans show the type and ruling; they do not establish the color of the ink or paper.

| Source | What to look at |
| --- | --- |
| [25 March 1911, Final Edition](https://www.loc.gov/item/sn83030193/1911-03-25/ed-1/) | A Roman headline and an italic headline above the newspaper name, between thin rules. Oval edition stamps flank the name. |
| [16 June 1891, Extra](https://tile.loc.gov/image-services/iiif/service:ndnp:nn:batch_nn_isahakyan_ver01:data:sn83030193:00206539586:1891061603:0237/full/pct:12.5/0/default.jpg) | The two EXTRA labels put the edition on either side of the name. The price line separates the masthead from tightly packed reports. |
| [20 April 1912, Latest Extra](https://www.loc.gov/item/sn83030193/1912-04-20/ed-1/) | Rectangular edition stamps and large display type make the breaking news clear. Narrow sans serif heads alternate with wider Roman heads below. |

- The ordinary front prints two of its headlines above the blackletter nameplate. The breaking front puts its lead headline and deck there instead. Oval edition marks become boxed EXTRA stamps, and the one-cent price line carries the reader's tabs.
- Pair briefs with narrow rules and vary the headline faces. Use one centered measure for the breaking story's prose, links, and votes, with room beside the story when it has art. Set the body flush left to keep word spacing even.
- Give the newsprint a slightly uneven edge, fine fibers, and wear near the margins. Keep the tone behind the text quiet enough for dark ink to read clearly.

### Tendril Monthly

The Vienna Secession's *Ver Sacrum* changed its cover from issue to issue. Use these scans as references for original artwork.

| Source | Credit | What to look at |
| --- | --- | --- |
| [January 1898 cover](https://artsandculture.google.com/asset/titelblatt-ver-sacrum-organ-der-vereinigung-bildenden-k%C3%BCnstler-%C3%96sterreichs-1898-jg-1-heft-1/NgGTFjIUaduJQQ) | Alfred Roller, Secession, Wien | Angular letterforms and an olive tree panel divide the ochre cover into blocks. The roots break out of the planter. |
| [September 1898 cover](https://onlinecollection.leopoldmuseum.org/objekt/7726-ver-sacrum-zeitschrift-der-vereinigung-bildender-kunstler-osterreichs-grunderausgabe-september-1898-1-jg-h-9/) | Leopold Museum, Vienna, inv. 5979 | Pale lettering and an image share a green field. The ruled edge and paper wear are visible even at a glance. |
| [*Duchess and Footboy*, 1901](https://artsandculture.google.com/asset/book-illustration-%E2%80%9Educhess-and-footboy%E2%80%9C-by-koloman-moser-in-ver-sacrum-1901-vol-4-no-21-p-356/hAGphvgR1ODMzg?hl=en) | Koloman Moser, Secession, Wien | Stems, diamonds, and a warm spot color form a frame around a strong black and white illustration. |

- Draw the angular masthead and serif copy in warm white against a saturated ink field, as on the September cover. Let exposed stock show through at the edges, and keep grain and wear quiet under the text.
- Give the botanical block print and geometric ornament room to make an impression. A broad leaf border on the left and a lighter chain on the right give the sheet different edges. Keep the gutter and story rules lighter so they guide the eye to the copy. Fit the plant print, angular lettering, and tabs into one masthead, with short German issue and imprint lines.

### Telegram Form

Use period cablegrams as references for original artwork. Each shows a different part of the form's design.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Anglo-American cablegram, 8 April 1897](https://storage.googleapis.com/mnhs-finding-aids-public/library/findaids/00698/pdf/5355.pdf) | James J. Hill Papers, Minnesota Historical Society | A blackletter company name and Atlantic route engraving sit above the routing fields. An oval purple stamp crosses a rule. |
| [Western Union telegram, 19 January 1917](https://www.archives.gov/files/historical-docs/doc-content/images/zimmermann-telegram.pdf) | U.S. National Archives | Service and filing boxes flank the large company name. Double rules separate the preprinted form from the typewritten message. |
| [Canadian Pacific railway telegram, 14 August 1933](https://hub.catalogit.app/northern-ontario-railroad-museum-and-heritage-centre/folder/entry/canadian-pacific-railway-telegram-from-t.-a.-wilson-esquire-to-s.-b.-mcconnell) | Northern Ontario Railroad Museum and Heritage Centre, item 2022.321.01 | Folded stock, hand marks, and uneven typewriter ink give the dispatch its material character. |

- Center the nameplate between Newfoundland and Ireland. Keep the engraved cable routes below the name, with the section tabs in a service box and the issue details opposite. Mark the selected service with a typed X in the browser.
- File each dispatch with its observation turn, message number, and word count. Use the form's blue border ink for links and rules. A violet receiving stamp crosses the masthead rule on ordinary editions. Reserve red for the breaking priority stamp and service field.
- Give the pale paper a matte, frosted finish with soft clouding and fine grain. Keep dark type clear by avoiding strong folds, directional streaks, and show-through behind the news.

### Sunday Funnies

Draw from the lettering, panel rhythm, and spot colors of early Sunday comics. The examples guide original page ornaments.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Little Nemo in Slumberland*, 14 February 1909](https://bmj2k.files.wordpress.com/2012/02/little-nemo-19090214-l.jpg?h=1024&w=790) | Winsor McCay, public domain strip, color scan via *The Saturday Comics*. The [Library of Congress](https://blogs.loc.gov/headlinesandheroes/2018/06/before-bang-pow-zap/) identifies the strip in that day's *Omaha Daily Bee*. | The lettered title is printed in two blocks across the first row. Numbered corners, tight gutters, and panels of several widths and heights guide the eye through the page. |
| [*The Washington Times*, 12 January 1919](https://comicbookexperience.com/exhibition/artifact/cs-ca-krazy-kat-1919-01-12-p174) | George Herriman and other artists, public domain scan via ComicBook Experience. | A narrow vertical strip runs beside the wide rows. Each strip has its own heading above boxed panels with irregular lettering and a strong black outline. The scan is monochrome. |
| [*Banana Oil* and *Count Screwloose of Tooloose*, 10 November 1929](https://1.bp.blogspot.com/-5R3_WgH8fkI/UIXvP7NyHWI/AAAAAAAAI1Q/Cg5OX3VFS0A/s1600/Screwball%2BSunday%2B3%2Bpage%2B1%2BMilt%2BGross%2B1929%2Bcount%2Bscrewloose.jpg) | Milt Gross, original public domain strips from the Paul Tumey collection in a 2012 presentation. | The original panels use a small palette of flat inks, warm paper inside the balloons, and expressive black contours. |

- The stock nameplate splits into vermilion and blue panels, with the section tabs between them on wide sheets and beneath them on narrow ones. Civilization titles use live lettering over the same two inks.
- Numbered corners and topic labels guide the eye through narrow gutters and slightly uneven black frames. Briefs pair in alternating wide and narrow panels. Breaking and analysis leads get their own row. Put the halftone dots in the colored bands and leave the news on quiet warm paper.
- Keep the comic art in the parts of the page that always print. The wide margin tells a three-panel story about a rising sun, the footer closes with a sleeping moon, and the earlier-report link takes the shape of a speech balloon.

### Pictogram Bulletin

Draw from the Vienna workshop's flat cuts, tight print labels, and open statistical plates. Use the reference images to guide original artwork.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Streiks und Aussperrungen*, plate 88 of *Gesellschaft und Wirtschaft*, 1930](https://www.davidrumsey.com/luna/servlet/detail/RUMSEY~8~1~325234~90094188) | Otto Neurath and Vienna's Social and Economic Museum, scan from the David Rumsey Map Collection, David Rumsey Map Center, Stanford University Libraries, under the [collection's terms](https://www.davidrumsey.com/about/copyright-and-permissions). The [Wienbibliothek im Rathaus copy](https://www.digital.wienbibliothek.at/wbrobv/content/pageview/2296036) is marked public domain. | A muted factory silhouette sets the context. Red fists of one size show the amounts, including partial units. The legend, years, and plate number make the sheet readable. |
| [Isotype leaflet, c. 1935](https://isotype.univie.ac.at/en/category/documents/) | Otto and Marie Neurath Isotype Collection, University of Reading, via the University of Vienna. Gerd Arntz designed the emblem. No reuse terms stated on the item page. | A black and red emblem and compact sans serif lettering establish the identity on pale stock. |
| [*Picture Dictionary*: voters, 1930–1933](https://www.wienmuseum.at/items/uploads/images/1762264128_1OpQwyeUzj4S.jpg) | Gerd Arntz and colleagues, Otto and Marie Neurath Isotype Collection, University of Reading, via the [Wien Museum](https://www.wienmuseum.at/folder_wissen_fuer_alle_Isotype_die_Bildsprache_aus_Wien). No reuse terms stated on the exhibit page. | Flat shapes, cutout details, and small specimen numbers give each figure a distinct silhouette. |

- Pair the geometric nameplate and workshop emblem with a pale skyline on the wide sheet. Numbered section tabs and report labels organize the briefs with open space and a single section rule. Set links in the dark text ink.
- Place the statistical plate before the account. Each red crate represents 10 percentage points; show partial crates and print the exact values and a key. A missing observation keeps its label and has no crates. Other kinds of evidence use a plain table.

### Glossy Photo Weekly

Study the cover and two interior arrangements from the [first issue of *LIFE*, 23 November 1936](https://www.life.com/history/lifes-first-ever-cover-story-building-the-fort-peck-dam-1936/). The scans and Margaret Bourke-White's photographs are from the LIFE Picture Collection. Use them for reference. The sample harbor photograph by [Paul Vanderbilt](https://www.loc.gov/item/2017868572/) is public domain and available to the reader.

| Source | What to look at |
| --- | --- |
| [Fort Peck Dam cover](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-34-756x1024.jpg) | A compact red nameplate and date strip frame a high contrast photograph. The image keeps its strong vertical proportions. |
| [Opening feature, page 9](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-35.jpg) | Volume and date flank the condensed name. A large photograph is followed by a narrow, heavy headline and a clear serif text block. |
| [Fort Peck spread, pages 14–15](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-38-1024x683.jpg) | One bold photograph anchors smaller pictures, captions, and short blocks of text. Most of the divisions come from the geometry of the images and the gutters. |

- Set a compact vermilion nameplate on warm coated stock. Use the narrow capitals of [League Gothic](https://www.theleagueofmoveabletype.com/league-gothic), an Alternate Gothic revival, for headlines, the issue line, and folios. Use the broad proportions and firm serifs of [TeX Gyre Schola](https://ctan.org/pkg/tex-gyre-schola), a Century Schoolbook revival, for running copy and captions. These are visual matches to the roles on page 9. Set the earlier report in a quiet italic and leave the links in text ink.
- On the widest sheet, a monochrome photograph can sit between paired briefs; on a narrow sheet it opens the story above the copy. Keep the caption with the picture. When there is no art, let the briefs take the full width of the grid and give the first row stronger headlines.

### Asymmetric Grid

Use [*Neue Grafik*](https://www.lars-mueller-publishers.com/neue-grafiknew-graphic-designgraphisme-actuel-1958-1965) as a model for how size and alignment can organize a page of type. The issues were edited by Richard Paul Lohse, Josef Müller-Brockmann, Hans Neuburg, and Carlo Vivarelli. The source images are for reference; the linked pages state no license to reproduce them.

| Source | Credit | What to look at |
| --- | --- | --- |
| [No. 1 cover, September 1958](https://www.theprintarkive.co.uk/cdn/shop/products/1092-Neue-Grafik-1958-LMNV-1_1200x1200.jpg?v=1663775971) | *Neue Grafik*, photographed by The Print Arkive. | A bold mixed case name lines up with an oversized issue number and small contents blocks. The cover itself is black on pale stock. |
| [No. 1 introduction](https://www.neugraphic.com/1/01a.jpg) | Original issue scanned by [Neugraphic](https://www.neugraphic.com/neue_grafik1.html). | Compact upright type, small headings and folios, and a narrow gutter carry the page without art or repeated rules. |
| [Concert posters, No. 4, December 1959, pp. 22–23](https://storage.ghost.io/c/f9/9b/f99be44b-1513-48cb-a1ee-84aa342901cb/content/images/S3/grafik/328/03_NeueGrafik_04_Seite_22-23.jpg) | Josef Müller-Brockmann's work, shown in the Lars Müller Publishers facsimile via [*Grafik*](https://www.grafik.net/making-history/). | Images and small captions start on different rows of the same grid. The content supplies the strong shapes and occasional color. |

- Set the bold mixed case name and the regular flush left copy in [TeX Gyre Heros](https://ctan.org/pkg/tex-gyre-heros). Its Helvetica roots make it a close visual stand-in for the journal's grotesque. Use weight and size for hierarchy and keep normal spacing in the copy.
- Keep the header to the nameplate and section tabs. On a wide sheet, the edition numeral and a narrow contents column labeled *Inhalt* sit beside the numbered reports. On a narrow sheet, leave out the contents and read down the left stack before the right. Use dark ink for links and let spacing and small labels set off the stories.

### Darkroom Contact Sheet

Draw from the photographer's working proof: pale exposures on a dark field, edge marks, and an occasional marked selection. Use the scans for reference.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*London 12*, 1952–53](https://www.nga.gov/artworks/86987-london-12) | Robert Frank Collection, gift to the National Gallery of Art. © Robert Frank Foundation. | The horizontal strips carry tiny edge numbers. Wax pencil rectangles mark a few choices and leave most frames untouched. |
| [*People in the City, and Signs*, Oakland, 1952](https://museumca.org/wp-content/smush-webp/2020/07/People-in-the-City-and-Signs-contact-sheet.jpg.webp) | Dorothea Lange, gift of Paul S. Taylor, © The Dorothea Lange Collection, [Oakland Museum of California](https://museumca.org/blog/how-omca-making-dorothea-langes-archive-available-all/). | Nearly square silver prints and small vertical edge lettering mark the strips. The black gaps are narrow and slightly uneven. |
| [*Benefit, The Museum of Modern Art, New York City*, 1977](https://web-drupal-cms-prod.clevelandart.org/sites/default/files/Jan-Feb_2020_Fink_A.jpg) | © Larry Fink, gelatin silver print shown by the [Cleveland Museum of Art](https://www.clevelandart.org/articles/proof-photography-era-contact-sheet). | Grease pencil corners show a proposed crop. Small file marks and a handwritten assignment label sit outside the frames. |

- Use the film edges for section tabs and frame numbers. A single red grease pencil outline marks the first print on each page. In the reader, a short white pencil stroke marks the selected tab. The thin gutters and narrow paper edge carry the design even when there are no photographs.
- Use Heros for the headlines and film lettering and Schola for the body. Vary the exposure of the pale prints slightly and keep links in the text ink. Give a breaking story the full strip. Put the analysis table on a smaller print with two crop corners beside the lead, or below it on narrow paper.

### Cut-and-Paste Zine

Use the handmade pages in [Cornell University Library's fanzine exhibition](https://exhibits.library.cornell.edu/punkfest/feature/rise-of-the-fanzines) as a starting point. Look at both covers and interiors: covers show how the pieces meet, and dense interiors show what makes the copy readable. Use these images for reference only.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Sniffin’ Glue*, no. 3, September 1976](https://taylakruger.wordpress.com/wp-content/uploads/2020/10/sg.jpg) | Mark Perry. Photograph credited to Burnside Rare Books by [Tayla Cyan](https://taylakruger.wordpress.com/2019/09/29/sniffin-glue-the-definitive-punk-zine/). No reuse license stated. | Loose marker lettering and a small typewritten line above a high contrast image. A lopsided frame and a staple give the cover its physical shape. |
| [*Anarchy in the UK*, no. 1, December 1976](https://www.sothebys.com/en/buy/auction/2022/the-sex-pistols-the-stolper-wilson-collection/jamie-reid-and-sophie-richmond-anarchy-in-the-uk) | Jamie Reid with Sophie Richmond and Vivienne Westwood, published by Glitterbest. Photographed by Sotheby’s. No reuse license stated. | Torn labels bridge adjacent pieces. News clippings, marker captions, and tilted black shapes carry the collage into the gutter. |
| [*City Fun*, 6 November 1979](https://www.mdmarchive.co.uk/artefact/9433/Distractions-Fast-Cars-Slaughter-and-the-Dogs-Grass-Roots-Books-Fanzine-1979) | Grass Roots Books, contributed by Abigail to Manchester Digital Music Archive. The archive lists CC BY-NC-SA 4.0. | In a packed interior without photos, heavy cut titles and a narrow vertical strip of lettering break up straight typewritten columns. |

- Paste a hand lettered nameplate over a torn toner block that runs into the spine. Add one staple and a soft copier shadow. Cut the section tabs from different kinds of type and ring the current tab in felt tip in the browser. Keep most of the copier dropout in solid blacks so the copy stays clear.
- Stagger whole clippings and vary their widths and indents. Give each category label its own treatment by position, including an outlined word and a vertical strip. Set the upright body in [Courier Prime](https://quoteunquoteapps.com/courierprime/) with dark underlined links. Use Heros and League Gothic for pasted headlines and reverse the breaking headline out of toner. The analysis table sits on a tilted newsprint backing beside the report on wide paper and below it on phones.
- Repeat three pairs of hand drawn vote marks in page order: circled plus and minus, arrows, and checked and crossed boxes. Fill the drawing when selected. Use the same artwork in the browser and game.

### Teletext Screen

Study Ceefax captures from the Teletext Museum for the type, few flat colors, and short lines of an actual text service. Use the captures as visual references.

| Source | Credit | What to look at |
| --- | --- | --- |
| [BBC1 page 100, 3 October 1983](https://teletext.mb21.co.uk/gallery/ceefax/evening/19831003/100.gif) | BBC Ceefax, captured by Mark Cook and [archived by the Teletext Museum](https://teletext.mb21.co.uk/gallery/ceefax/main1.shtml). | A blue band carries the yellow block name. Right aligned page numbers, dotted leaders, and short blue rules organize the compact index. |
| [King's Cross fire report, 28 November 1987](https://teletext.mb21.co.uk/gallery/ceefax/ceefax-298s03-19871128.GIF) | BBC Ceefax, [Teletext Museum's In Vision archive](https://teletext.mb21.co.uk/gallery/ceefax/in-vision.shtml). | A thin blue signal line passes behind cyan and yellow block letters. The white opening and cyan paragraphs share one left edge above the bottom page links. |
| [Freddie Mercury report, 25 November 1991](https://teletext.mb21.co.uk/gallery/ceefax/cx_merc2.gif) | BBC Ceefax, [Teletext Museum's 1991 gallery](https://teletext.mb21.co.uk/gallery/ceefax/main2.shtml). | A small cyan news mark sits beside the headline, leaving most of the frame to the story. A blue strip holds the related page numbers. |

- Use [Ben Harris's Bedstead](https://bjh21.me.uk/bedstead/), based on the Mullard SAA5050 character generator, for selectable text. Draw a short mosaic nameplate and keep most type to white, cyan, or yellow on black. Use solid blue bands for divisions and links to numbered pages.
- Give the ordinary edition an index with dotted leaders and right aligned addresses. The same numbers mark the stories below. A row jumps to the headline in the browser and opens the article in the game. On the breaking edition, put the lead first, with the directory beside it or below on phones. Set the analysis evidence like a teletext price table, with values aligned on the right and missing rows labeled in words. Let the reading rows reflow on narrow screens.

### Mission Console

Draw from Apollo and Shuttle ground control. Use these photographs for reference.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Apollo 11 at touchdown, 20 July 1969](https://www.nasa.gov/image-detail/amf-s69-39601/) | NASA, S69-39601. | Tightly grouped switches and labels share a sloped surface. A control belongs to a bank, with blank space separating the banks. |
| [Apollo 13 Mission Control, 16 April 1970](https://www.nasa.gov/image-detail/amf-s70-35368/) | NASA, S70-35368. | A few large plots and tables serve the room. The smaller console screens carry denser readouts. |
| [Shuttle Mission Control panel](https://www.nasa.gov/wp-content/uploads/static/history/computers/p256.jpg) | NASA, S-80-26315, figure 8-2 in [*Computers in Spaceflight*](https://www.nasa.gov/wp-content/uploads/static/history/computers/Ch8-2.html). | A dark CRT displays aligned blocks of text. Recessed keys and separate annunciator banks sit on the lighter console around it. |
| [Working DEC VT100](https://commons.wikimedia.org/wiki/File:DEC_VT100_(30280228885).jpg) | Wolfgang Stief, CC0. | The recessed hood shades the rounded glass. A broad reflection and dark corners show the shape of the tube even where there is no text. |

- Set the masthead and recessed section keys into a short rail of painted metal. Use Heros for the engraved legends and show the real issue turn on digit drums. Put screws and pull handles on the frame. Recess the screen in a dark hood and use edge shadows, a soft reflection, and a fine raster to show the curve of the glass. Use [IBM Plex Mono](https://github.com/IBM/plex) with a soft phosphor glow and brighter green for headings and figures.
- Keep the issue on one tube. Pair ordinary briefs with thin rules. Light the amber caution lamp for a breaking front and set its lead in larger type above a double rule on the same glass. Put the analysis table beside the lead's prose on wide screens and below it on phones, with values aligned on the right and missing observations labeled in words.

### Endless Scroll

Use these contemporary timelines as visual references. Their screenshots show how a feed can mark identity, time, and actions without interrupting a post.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Bluesky Following feed](https://is1-ssl.mzstatic.com/image/thumb/PurpleSource211/v4/54/33/44/54334473-5955-3c02-0ef4-855bc2374078/ios_5.5_1opener.png/392x696bb.png) | Bluesky, [App Store listing](https://apps.apple.com/us/app/bluesky-social/id6444370199). | Circular avatars mark the start of a post. Short timestamps sit by the byline, and action icons follow the copy. |
| [Threads web update](https://about.fb.com/wp-content/uploads/2025/04/Threads-Web-Updates_Header.jpg) | Meta, [Threads newsroom announcement](https://about.fb.com/news/2025/04/new-features-threads-web-experience/). | A short tab strip sets the scope. A quiet vertical rule ties related posts together. |
| [Mastodon 4.4 mobile web](https://blog.joinmastodon.org/2025/07/mastodon-4.4/hero_hu_9095b105a5f7d04d.png) | Mastodon, [release announcement](https://blog.joinmastodon.org/2025/07/mastodon-4.4/). | Post text, optional media, and an action row share one width on a narrow screen. |

- Give each news category a recurring account with a display name, handle, and distinct round icon. For example, Trade Winds reports on routes, Treasury Ledger covers the economy, and Congress Floor reports on the World Congress. Use the same tag priority as headline marks and the publication account when no tag matches. Show a turn by the account name on every post. When no observation turn was recorded, use the issue cutoff. Keep the cutoff out of the masthead and leave out engagement counts.
- Keep one post per row. On wide screens a thin spine connects the avatars and optional art can sit beside the copy. On phones put the account above full width text and stack any attachments below. Keep the masthead short, with the title and sections sharing a row when they fit. Give breaking news priority through type and a short accent rule.

### E-Paper Edition

These devices show how a reflective screen can carry a whole edition. Use the photos for reference.

| Source | Credit | What to look at |
| --- | --- | --- |
| [NRC front page on reMarkable](https://terkuile.app/assets/remarkable-paperboy/nrc.jpg) | [reMarkable Paperboy project](https://terkuile.app/projects/remarkable-paperboy.html). | The gray of the display and the surrounding frame stay visible around the entire printed page. |
| [New York Times on Kindle Paperwhite](https://techinch.com/content/blog/387-On-the-Kindle-Paperwhite/kindle-nyt.JPG) | [Techinch](https://techinch.com/blog/On-the-Kindle-Paperwhite). | A simple section list and compact article titles give readers a way into the edition. |
| [USA Today on Plastic Logic's QUE](https://scx2.b-cdn.net/gfx/news/hires/ereaderboomk.jpg) | Associated Press, [Phys.org](https://phys.org/news/2010-01-e-reader-boom-kindles-variety-options.html). | The broad display fits several columns and lets a lead story anchor the page. |

- Use a matte gray panel and a thin grip edge to suggest the device. Set the masthead and reports in Schola and the controls in Heros. Give each report a number that follows the editor's reading order. Repeat it beside the headline on the front, in the browser contents rail, and in the page controls. Keep the front free of pictures and use engravings only inside reports.
- In the browser, let readers turn pages, change type size, and return directly to the front. In the game, numbered headlines open the article detail view, and the section sheets retain the full reports. Keep analysis figures with their report and hatch a missing row while retaining its text label.

### Union Press Weekly

Three fronts from the Library of Congress [Chronicling America collection](https://www.loc.gov/collections/chronicling-america/about-this-collection/) give this industrial weekly its direction. The Library lists them as believed to be in the public domain or without known restrictions.

| Source | Scan contributed by | What to look at |
| --- | --- | --- |
| [*Industrial Freedom*, April 22, 1899](https://tile.loc.gov/image-services/iiif/service:ndnp:wa:batch_wa_hemlock_ver02:data:sn88085617:00211108484:1899042201:0208/full/2000,/0/default.jpg) | Washington State Library | An outlined serif nameplate and fine rules above close columns. An ornamental border picks out a heading while leaving the surrounding copy plain. |
| [*The Labor World*, February 21, 1903](https://tile.loc.gov/image-services/iiif/service:ndnp:mnhi:batch_mnhi_isuzu_ver01:data:sn78000395:00212472475:1903022101:0031/full/2000,/0/default.jpg) | Minnesota Historical Society | Heavy masthead type, condensed display heads, beaded rules, and a union label in the advertising column. Different rules give different notices their place. |
| [*The Commonwealth*, November 15, 1912](https://tile.loc.gov/image-services/iiif/service:ndnp:wa:batch_wa_cedar_ver01:data:sn84025731:00211107716:1912111501:0093/full/2000,/0/default.jpg) | University of Washington Libraries | Small boxed matter flanks the nameplate. A condensed banner and a full-width deck give way to close, ruled columns. |

- Put an engraved treadle press in the left masthead box. The curved spokes, open platen, and foot treadle follow the [1903–04 Old Style Chandler & Price press](https://collections.museumsvictoria.com.au/items/404303) at Museums Victoria. The drawing is original; the museum photo is CC BY 4.0. Use bold Schola above dark running copy and keep the slightly worn type and press visible in text-only editions.
- Use the linked lozenges of *The Labor World* around the masthead boxes and selected notices. Use double rules across the issue strip and fine straight rules between reports. Concentrating the ornament on the boxed matter preserves the hierarchy of the original. Fill the right box with the actual edition and cutoff and move them below the title on narrow paper.
- Set a condensed League Gothic breaking banner over a wider deck. Mix condensed and compact serif heads in paired briefs. On analysis pages, set the evidence alongside the prose as a compact returns table with dotted rules and missing turns labeled. Keep the harbour cut optional.

### Pink Market Sheet

This industrial financial sheet draws on the way trade papers put prices and market commentary on the same page. The [*Financial Times* history by Anita Hague and Richard Asquith](https://www.asiarchive.com/wp-content/uploads/2013/03/587.pdf#page=3) dates the change from white to pink paper to 1893. Use pale salmon as the stock color and print in dark ink.

| Source | Credit | What to look at |
| --- | --- | --- |
| [*Financial Times*, February 13, 1888](https://upload.wikimedia.org/wikipedia/commons/1/12/Financial_Times_1888_front_page.jpg) | Financial Times scan, [public domain](https://commons.wikimedia.org/wiki/File:Financial_Times_1888_front_page.jpg). | An ornate blackletter title over a narrow, ruled edition line. This issue predates pink paper. |
| [*The Financial News*, October 10, 1905](https://sammlungen.ub.uni-frankfurt.de/rothschild/download/webcache/1000/4301123) | Rothschild Collection, Universitätsbibliothek Johann Christian Senckenberg. [Digitization policy](https://sammlungen.ub.uni-frankfurt.de/wiki/digipolicy). | Boxed masthead ears and separate columns for prose and figures. |
| [*The Financier and Bullionist*, June 27, 1905](https://sammlungen.ub.uni-frankfurt.de/rothschild/download/webcache/1000/4301194) | Rothschild Collection, Universitätsbibliothek Johann Christian Senckenberg. | Small uppercase headings, narrow column rules, and compact quotation tables next to reports. |

- Set the nameplate in UnifrakturMaguntia over an original drawn swash, with two ruled ears. The left one holds the numbered contents; the right one prints the reporting cutoff and flags a special edition. Let the pale salmon stock supply the color and use dark rules and links.
- Arrange ordinary reports in two pairs, using TeX Gyre Schola, centered capital headings, and fine rules. Run the breaking headline across the page between heavy rules. Set actual observations beside the analysis lead as a compact returns table with aligned figures, a shared percentage scale, and missing observations called out. Leave out ads, prices, and category marks.

### Ottoman Official Gazette

The early *Takvim-i Vekayi* issues [1](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0001.pdf), [3](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0003.pdf), and [67](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0067.pdf), digitized by Ankara University, show the leafy title device, ornamental type rules, tight columns, and ink showing through the paper.

Print the Ottoman Turkish label **جریده** (*cerîde*, gazette) in an original cartouche with the English masthead. Use [Amiri](https://aliftype.com/amiri/) for the label and display type. Its Naskh forms draw on the later Bulaq Press, and its Latin letters echo the stroke contrast while keeping English headings legible. Use TeX Gyre Schola for the reports. Put the real issue turn beside the section tabs, draw divisions with uneven ink pressure, and carry the rag paper and faint reverse impression behind the entire issue.

### Brazilian Lithographic Weekly

Use an outlined nameplate, hatched penwork, and faint stone impression like the title work in Angelo Agostini's [*Revista Illustrada* no. 207](https://dami.museuimperial.museus.gov.br/dami/handle/acervo/4148) at Museu Imperial and [no. 231](https://commons.wikimedia.org/wiki/File:Revista_Illustrada_n231.pdf) from Brazil's National Library. Draw the frame and penwork for the newspaper. Follow the inside pages for close setting, upright and italic report heads, and thin divisions. Place the section menu and real issue details in the strip under the title.

### Constructivist Journal

Take the condensed display type and strong blocks of flat ink from [*LEF* no. 2 (1923)](https://www.moma.org/collection/works/15160) and [no. 2 (1924)](https://www.moma.org/collection/works/15163) at MoMA. Use dark ink and green in the nameplate and large report numbers. Keep the reports in compact serif type, as on the [inside pages of no. 1 (1923)](https://ruslitrev1917.imli.ru/source/periodicals/LEF/LEF-1923-01/). In analysis, match the bars to a shared percentage scale and leave missing observations unfilled with a text label.

### Painted Procession Panel

*The Agora Dispatch*, for Ancient Greece, follows the [painted wooden Pitsa panel](https://www.searchculture.gr/aggregator/edm/mnam/000150-460811?language=en). A shallow procession in red, mineral blue, and dark ink leaves open space for the masthead. The [companion panel](https://commons.wikimedia.org/wiki/File:Pitsa_panel_NAMA_16466_1.jpg) guides the breaks in the mottled gesso that expose the dark timber. Short Greek labels accompany the English section names. Original painted signs distinguish the 11 headline categories. A lyre marks culture, a handled jar marks trade, and a sailing galley marks international news. Untagged reports get a small palmette.

### Zulu Letterpress Weekly

The Industrial and Modern design for the Zulus takes its narrow slab lettering from the [first issue of *Ilanga lase Natal*, 10 April 1903](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_Ist_edition_Vol_1_No_1_p_1_c_1.pdf). The drawn isiZulu nameplate reads *Izindaba Zethu* (Our News). The English running title shares the ruled issue line with the turn. The [1919 inside page](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_April_25_1919_p_2_c_5.pdf) and [1920 inside page](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_Oct_1_1920_p_7_c_1.pdf) inform the mix of boxed, condensed, and serif headings over closely set reports.

### Voyager’s Chart

*The Voyagers’ Record*, for Renaissance and Industrial Polynesia, follows [Tupaia’s chart](https://teara.govt.nz/en/map/46867/tupaias-chart), the [1776 Forster copy](https://www.uni-potsdam.de/en/iaa-cult/staff/schwarz/tupaias-map), and the [1778 Forster and Faden chart](https://www.sl.nsw.gov.au/collection-items/chart-representing-isles-south-sea). Reports sit in the open water of a pale laid chart with the fold in the gutter. Island contours, shoals, and pen labels vary in scale. A frigatebird, flying fish, shell, and dolphin occupy open spaces away from headlines and geographic marks. The original animal sketches draw on the practice of voyage notebooks such as [Sydney Parkinson’s](https://searcharchives.bl.uk/catalog/032-003410273).

### Central Daily Press

This Modern and Atomic format for China follows the [1928 inaugural issue](https://commons.wikimedia.org/wiki/File:Central_Daily_News_%E4%B8%AD%E5%A4%AE%E6%97%A5%E5%A0%B1_1928.02.01.pdf) and [1945 front page](https://commons.wikimedia.org/wiki/File:Central_Daily_News_Front_page_1945-09-10.jpg) of *Central Daily News*. The right rail holds the issue turn and the hand drawn brush nameplate 國政日報 (*The State Affairs Daily*), printed from a transparent PNG. Set the short English runner in blackletter over ruled story groups on pale groundwood stock with short pulp fibers.

Follow the reference's changes of type between headlines, deck, and copy. Use compact Latin subsets of [WenKai](https://github.com/lxgw/LxgwWenkaiTC) and [Zhuque Fangsong](https://github.com/TrionesType/zhuque) for display text and reports. Use broad, flared Latin capitals based on the stroke shapes of [clerical script](https://www.metmuseum.org/art/collection/search/36445) for leads and section labels.

## Rendering constraints

- Pair briefs above 760 CSS pixels of paper width. Keep copy, links, votes, and evidence in reading order at every width. Use the margins in `vox-agents/src/newspaper/renderer/layout.ts` so the reader and export have the same geometry.
- The browser styles the selected tab. The game draws its own selection. Use `--vd-vote-background` when the exported vote icons need a background.
- Use paper, ink, and accent tokens for rules and controls, and bundle artwork for intricate motifs. Give browser ornaments an export equivalent and avoid CSS filters. For example, the inscription's fixed bottom frieze ends the exported page.
- Style figures through `vd-number` and names through `vd-name`. Names are underlined by default.
