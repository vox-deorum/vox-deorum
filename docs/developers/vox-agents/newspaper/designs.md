# Newspaper designs

A design supplies an issue's layout, type, colors, and ornaments. Its `label` describes the format in the browser menus, such as **Steam-Press Broadsheet**. Its `title` is the fallback printed masthead, such as *The Morning Ledger*. The design ID is the label in kebab case, such as `steam-press-broadsheet`. Labels name the format without real-world proper names; titles can carry real-world flavor, but never a modern brand or newspaper name. [Masthead rules](editorial.md#masthead-rules) can change the printed title. The [renderer](renderer.md) uses the saved presentation for browser reading and game export.

## Add or change a design

1. Add or edit a JSON entry in `vox-agents/newspaper/designs/`. Give it a format `label`, a printable `title`, the renderer family, layouts, and page labels. Add a `rendering` block when the design needs markup that its family's plain layout does not produce; see [Rendering options](#rendering-options). Keep the design ID stable for overlays and archived issues. Set `when` and `weight` for the era and civilization where it fits. To target a civilization group from `constants.json`, use its shortcut, such as `self.is.westAsian`.
2. Reuse a family where possible. Put shared layout CSS under `vox-agents/newspaper/src/reader/families/` and scope it by `data-design`. Scope CSS for one publication design by `data-publication-design` and import it after its family in `reader.css`. A new family also needs a presentation schema entry, layout defaults, and vote icons under `newspaper/public/assets/families/`.
3. Register any [artwork](#design-assets) and capture the updated front page from source with the command below. Open the image and inspect the design. Use a [replay PNG](replay.md#generate-examples-from-the-command-line) if you need to see a recorded issue.

### Capture design screenshots

During design, review a fresh rendering. Generate a screenshot from source for an edited template, or open the standalone HTML study in a browser. Save builds, automated tests, and programmatic fixes for later.

```sh
npm run newspaper:screenshots -w vox-agents
```

The command uses installed Edge or Chrome to capture each stock layout's sample front page from source. It shows vote icons in the game's control positions. The default width is 1000 pixels, and the command reports where it wrote the images.

To capture the Steam-Press Broadsheet at phone width:

```sh
npm run newspaper:screenshots -w vox-agents -- --design steam-press-broadsheet --layout broadsheet --width 360
```

For a layout review, capture at 360, 1000, and 1200 pixels in separate folders. Check how the briefs pair and whether the titles and body text have enough room. For a textured design, also capture a tall page, because a short screenshot can hide a hard tile seam.

### Redesign an existing template

1. **Pair the baseline with real examples.** Give GPT-6-Luna the design ID, the ordinary edition screenshot, and the source under [Families and designs](#families-and-designs). Ask it to download authentic examples beside the screenshot and verify that each image opens. Find three references with distinct cues, such as a close view of the material, the way an intact example groups entries, and the way it uses color or controls. Record each source URL, credit, license, and what to look for.
2. **Ask Claude Code Opus for each study and revision.** Give it the baseline, the reference images, and one output path. Ask it to compare the original lettering, page structure, and surface. Use GPT-6.2 Astra by default for new SVG ornaments, icons, and paper textures. Give Opus those assets to compose into one offline HTML file with the fonts and artwork embedded. Keep the ordinary edition's copy and controls for comparison. Pair whole stories in reading order on wide paper and stack them at 360 px. Include an icon swatch when the format uses a set of marks, such as headline symbols or account avatars. See the [example study brief](#example-study-brief).
3. **Open the study at wide and narrow widths.** Check whether the format comes through, the first story starts near the top, and the text and controls read clearly. Check a text-only issue even if the study includes sample engravings or illustrations. Share the HTML for feedback before changing the template. Whenever you share a study or an updated design, include direct links to its references.
4. **Port the approved study and compare the screenshots.** Use GPT-6.2 Sol for ports that can be implemented in parallel. Reuse the reader's structure and controls where possible. Capture ordinary, breaking, and analysis at 1200 px for game width and 360 px for narrow reading. If the shared sample stories pull the design out of period, also look at an issue with period copy and a civilization masthead.
5. **Record the direction and why it works.** Add sources, decisions, and proposed changes to [Design decisions](#design-decisions). Put lessons that apply across templates in [Design guidelines](#design-guidelines). Leave local studies, screenshots, and generated files out of the guide.

For a parallel batch, give each study its own template and screenshot folder. Run the Luna searches in parallel and start each Opus study when its references and SVG artwork are ready. Give each port its own design files, and keep one writer for the shared renderer.

### Example study brief

This brief, adapted from the one that produced the adopted Winged-Sun Papyrus study, asks Opus for a second study. Fill in the placeholders. For a first study, leave out the earlier study input. Give a smaller copy of any large reference image.

```text
Work in <repository> on one independent design sketch for Vox Deorum's Winged-Sun Papyrus newspaper. Read only these inputs:
- <folder>/<first-study>.html (first HTML demo, including its four sample stories)
- <folder>/<baseline>.png (current production baseline)
- <folder>/<reference>.jpg (The Met's facsimile of Nakht's offering chapel)
Write only <folder>/<new-study>.html. Use the painted horizontal registers, lotus bands, and limited pigment (teal, terracotta, ochre) as starting points. Choose your own composition and draw original SVG where it helps. Make the surface, marks, and lettering feel like the historical artifact. Keep the upper margin minimal, the masthead short, and body text conspicuous against quiet texture. Use the same four articles and the labels The Register and Trade. Arrange the four stories in two pairs over 760 px and stack them in order at 360 px. Keep one continuous text column per story, recognizable navigation, links, and sample votes. Output one self-contained offline HTML with no external dependencies. Give each function a brief purpose comment. Write plain language without em dashes. Codex will verify the result in a browser.
Stay within the assigned paths and task. Preserve unrelated edits. Do not change Git state, delegate further, or access secrets. Report blocked actions and uncertainty instead of attempting workarounds. Return the affected paths and evidence for each acceptance criterion.
```

## Design guidelines

**Space and legibility.** Minimize the blank space above the masthead and keep the masthead short so the stories start sooner. Keep header text that helps identify or navigate the issue. Drop generic descriptions and repeated issue labels. Let ornament do double duty as a border or a divider. Give the copy strong contrast, including when the source sets pale lettering in a dark ink field. Soften any watermark or texture that competes with it. Check narrow widths before shrinking body text to save space.

**Article evidence.** Leave out standalone Sources blocks and repeated editor credits. Put attribution and caveats in the story where readers need them. Use a table or caption when it makes figures and missing observations easier to read. Keep source records in the editorial audit.

**Dates.** Give the issue date a clear place in the imprint when the original does. Use the date the issue actually carries, such as its cutoff turn. In a story dateline, distinguish the observation turn from the issue turn if the latter fills an empty field.

**Story grid.** Keep ordinary newspaper fronts in two columns and two rows of whole reports on wide paper. Read across the top pair before the next pair. On narrow paper, stack the same reports in order. Borrow typography, rules, and ornament from multi-column originals while keeping that grid. A breaking or analysis lead can span both columns; pair its briefs underneath.

**Type.** Compare a close view of the source with the same sample copy in each candidate font. Match the letter shapes, widths, case, and weights separately for the masthead, headlines, issue line, and running copy. Use a documented period face or a close revival when available, and embed the licensed study fonts so a fallback cannot change what the reviewer sees. Check word spacing and line breaks at wide and narrow widths. Set copy flush left when browser justification leaves large gaps. Where the source uses another script and the news is in English, pick a legible Latin face and keep invented marks separate from historical writing.

**Local lettering.** When a source uses lettering as part of the design, use meaningful words in the language of that tradition. A Japanese publisher's slip can say 版元 and a Mexican street sheet can carry a Spanish imprint. Choose words that fit the job of the mark, such as naming the publisher, numbering the issue, or identifying a supplement. Keep the masthead, navigation, and stories legible in the reader's language. Decorative lettering can have a translation or an accessible label where readers need it.

**Ornament.** Look at where the source uses decoration, as well as what it draws. A period border around two masthead boxes can identify a sheet while ordinary stories keep their plain rules. Give distinctive marks a place that every issue renders, such as the masthead, tabs, side margins, or foot. Trim blank space and repeated decoration before cutting a feature such as the broadsheet's waterfront engraving. Preview the issue without story illustrations. Then hide the English temporarily and check whether the composition still suggests the artifact at wide and narrow widths.

**Material and layout.** Look for variation in the originals and give it a place in the design. Unequal margins, gaps in a rule, a shift between pigment and its outline, and changes in the paper tone come from materials and printing. Apply the cues the source shows, at the scale it uses them. On a handmade sheet, vary the width and starting point of whole pieces. A uniform row of tilted boxes still reads as a grid. Short labels can take more expressive lettering than long passages. Draw rules where they help the reader find a section or follow a table, and keep the reading order predictable.

**Old screens.** Study a photograph of the display switched on. A dark panel and green type on their own still read as an ordinary web page. Show the depth of the bezel, light falling off near the edges of the glass, and the way phosphor lights the letters. Put the strongest reflections near the edges so the text stays sharp. The housing and display should read as parts of the same object even with a text-only issue.

**Controls.** Make tabs and vote marks look like part of the artifact. On bronze, cut the plus and minus into the writing plate with a darker mark for a selected vote. On block printed paper, keep small shifts in the ink inside the outline so the edge stays clear. For a screen, distinguish its physical controls from the type and rules on the glass. Leave room to click around the marks. Underline links in the body or border ink. Keep red for printed marks and other accents, since a red underline can look like a correction.

**News type icons.** Use headline marks when they fit the source's visual language. Leave them out of formats that distinguish reports through type and rules alone, such as the Steam-Press Broadsheet. If the design calls for marks, draw a separate SVG for each category, with silhouettes that stay distinct at reading size. Add `headlineTopicMark: true` to the design's `rendering` block. The reader chooses the first matching tag in this order: military, congress, science, religion, culture, trade, economy, cities, domestic, international, politics. The older `foreign` tag counts as international. Check mixed and untagged stories and give each mark an accessible label.

**Pictorial evidence.** Give decorative silhouettes and data symbols separate places on the page. When repeating a symbol to show a quantity, keep the unit size fixed, provide a key and exact values, and label missing observations explicitly.

## Rendering options

Some designs change the markup the shared reader builds for stories and the masthead. Each built-in design entry in `vox-agents/newspaper/designs/` can declare an optional `rendering` block with one or more of the options below, such as `headlineTopicMark: true` and `storyTurn: "docket"`. The reader looks the block up by the issue's saved design ID through `getDesignRendering` in `vox-agents/src/newspaper/renderer/design-rendering.ts`, which also holds the option schema. Nothing is copied into saved issues. A design without the block gets its family's plain layout. A custom overlay design gets the same, because overlays cannot set `rendering`.

| Option | What it does | Stock designs |
| --- | --- | --- |
| `headlineTopicMark: true` | Adds a category mark chosen from the story tags. The design can show an icon or print the category name. | Winged-Sun Papyrus, Cracked Oracle Shell, Cuneiform Tablet, Forum Bronze, Bound Palm Leaves, Painted Screenfold, Knotted Cord Account, Cut-and-Paste Zine |
| `accountTimeline: true` | Gives each post a recurring category account, avatar, and turn. | Endless Scroll |
| `reportPages: true` | Adds a numbered edition overview and individual report pages in the browser. Game pages keep the full reports and link to them from the overview. | E-Paper Edition |
| `storyTurn` | Places a turn in a date box, margin docket, dateline, or beside the headline or entry. A dateline uses the issue turn if the observation turn is missing and labels it accordingly. | Stargazer’s Almanack, Courier Slips, Quayside Ledger, Telegram Form, Teletext Screen |
| `registerEntries` | Splits a story into a heading cell and an account cell; `pageLayouts` limits it to some page layouts, `briefsOnly` to briefs. | Telegram Form |
| `briefHeadingCell: true` | Groups a brief's headline and observation turn with its printed address. | Teletext Screen |
| `evidenceFirst: true` | Puts an analysis lead's evidence before its text. | Pictogram Bulletin |
| `evidenceMarks: "crates"` | Shows comparable lead percentages as equal units of ten, with partial units, exact values, and a key. | Pictogram Bulletin |
| `evidenceMarks: "bars"` | Shows comparable lead percentages as scaled bars alongside their exact values. Missing observations have no filled bar. | Pink Market Sheet, Woodcut Tidings |
| `leadCover` | Turns the lead image into cover art: `image-first` above the copy, `side-panel` beside a copy panel. | Glossy Photo Weekly, Brocade Picture News |
| `mastheadImprint` | `issue` adds the cutoff label as an issue line; `edition` adds the edition number and the cutoff unless the date is printed elsewhere; `returns` puts numbered section tabs and the cutoff in boxes beside the title. The editor records an edition number only for `edition` designs. | Coffeehouse Half-Sheet, Steam-Press Broadsheet, Brocade Picture News, Hawker’s Handbill, E-Paper Edition, Union Press Weekly, Pink Market Sheet |
| `mastheadDate` | Puts the cutoff date beside the tabs (`register`) or in the title (`title`). | Illuminated Town Book, Woodcut Tidings, Quayside Ledger, Coffeehouse Half-Sheet, Stargazer’s Almanack |
| `titleOrnamentBefore` | Sets the words a masthead ornament should appear before. If the words are absent, the ornament goes below the title. | Quayside Ledger |
| `sectionCatchword: true` | Prints a control at the foot of the page that opens the next section. | Coffeehouse Half-Sheet |
| `dispatchFields: true` | Prints an office filing box at the masthead and puts the turn, message number, and word count above each dispatch. | Telegram Form |
| `mastheadLegend` | Adds a printed label with its language and an English gloss in the masthead or dated register. | Brocade Picture News, Woodcut Tidings |
| `storyOrder: "observed-turn"` | Puts the lead first, then stories by observation turn, with undated stories last. | Stargazer’s Almanack |
| `frontStacks: true` | Flows the ordinary front down two stacks before crossing the gutter. | Asymmetric Grid |
| `storyGrouping: "leaves"` | Puts the lead on its own leaf and pairs briefs on leaves with a stitch between. | Bound Palm Leaves |
| `storyGrouping: "film-strips"` | Pairs briefs on numbered strips and puts lead evidence in its own frame. | Darkroom Contact Sheet |
| `overlay: "cotton-cords"` | Draws hanging cotton cords over the publication. | Knotted Cord Account |

When a new template needs markup that no option produces, add an option to the schema in `design-rendering.ts` and to the reader. Name it for the behavior, not the design. Reuse an existing option when one fits instead of checking a design ID in `story.ts` or `mount.ts`.

Every layout keeps the editor's story order except `storyOrder: "observed-turn"`. Endless Scroll shows the turn by the account name; Quayside Ledger prints it beside the topic. Both can fall back to the issue turn. Telegram Form and Teletext Screen put the observation turn near the headline. Courier Slips uses a margin docket and Stargazer’s Almanack uses a ruled turn field; both show **Undated** when no observation turn was recorded.

## Families and designs

A renderer family supplies the shared structure. A design can give it a distinct composition without changing the reader's article and interaction model. The references below identify techniques to borrow.

| Stock design | Family | Layout and source |
| --- | --- | --- |
| Forum Bronze (`forum-bronze`) | `inscription` | Framed, centred notice board. Roman *Acta Diurna*, Pompeii election notices, Trajan’s Column capitals, and a [bronze *tabula ansata*](https://metmuseum.org/art/collection/search/251144) for the masthead panel. |
| Cracked Oracle Shell (`cracked-oracle-shell`) | `folio` | A broken [turtle plastron](https://asia-archive.si.edu/object/F1985.35/) with incised seams and oracle bone signs, for East Asian civs. |
| Cuneiform Tablet (`cuneiform-tablet`) | `folio` | Clay tablet with paired entries for West Asian civs. [Babylonian Chronicle tablets](https://artsandculture.google.com/asset/the-life-and-times-of-nebuchadnezzar-ii/6AFSiGg9EQkQ7Q?hl=en): an uneven rim, a pressed wedge stamp, and scored rules across each pair. |
| Winged-Sun Papyrus (`winged-sun-papyrus`) | `folio` | Stacked painted registers for North African civs. [Nakht’s chapel](https://www.metmuseum.org/art/collection/search/548438): lotus friezes, painted columns, and a winged sun over a pale plaster wash. |
| Scented Court Letters (`scented-court-letters`) | `folio` | Letters on dyed paper. [Gen’ei poetry manuscript](https://emuseum.nich.go.jp/detail?content_base_id=100171&content_part_id=000&langId=en): violet dye, washi fibers, and a folded slip at the foot. |
| Bound Palm Leaves (`bound-palm-leaves`) | `folio` | Bound leaves for India, Siam, and Indonesia. [Bengal palm leaf folio](https://www.metmuseum.org/art/collection/search/74850): a painted cover, worn leaf edges, and central binding holes. |
| Painted Screenfold (`painted-screenfold`) | `folio` | Accordion panels for The Maya and The Aztecs. [Dresden Maya Codex](https://www.slub-dresden.de/en/explore/manuscripts/the-dresden-maya-codex/content): red registers and brush signs in both margins. |
| Knotted Cord Account (`knotted-cord-account`) | `folio` | Reports hanging from a shared cord, for South American civs. [Inka khipu](https://dma.org/art/collection/object/5328374): hanging strands divide wide reports and mark the start of narrow ones. |
| Winter Count Hide (`winter-count-hide`) | `folio` | Painted hide for North American and steppe civs. [Lone Dog’s winter count](https://centerofthewest.org/2015/12/05/treasures-lone-dogs-winter-count/): a spiral of yearly pictographs, bordered with bead rows after [Haudenosaunee wampum](https://www.onondaganation.org/culture/wampum). |
| Stamped Bark Cloth (`stamped-bark-cloth`) | `folio` | Stamped bands for Southeast Asian and Pacific civs. [Tongan ngatu](https://collections.tepapa.govt.nz/object/83325): beaten bark and stamped triangles, with a [Marshallese rebbelib stick chart](https://www.metmuseum.org/art/collection/search/311297) for the ornaments. |
| Serpent Runestone (`serpent-runestone`) | `folio` | Carved stone over vellum for Northwestern European civs. [Jelling monuments](https://en.natmus.dk/historical-knowledge/denmark/prehistoric-period-until-1050-ad/the-viking-age/the-monuments-at-jelling): red serpent bands and interlace. |
| Imperial Purple Codex (`imperial-purple-codex`) | `folio` | Gold and silver letters on purple vellum for Southern, Central, and Eastern European civs. [Rossano Gospels](https://artsandculture.google.com/story/9wXBYc45V5WHdA): dyed parchment and gilt panels. |
| Illuminated Town Book (`illuminated-town-book`) | `folio` | Ruled vellum with short notices. [Hours of Catherine of Cleves](https://www.themorgan.org/manuscript/76941): gilt initials and ruled notices. |
| Embroidered Frieze (`embroidered-frieze`) | `folio` | Centered lead above a band of briefs. [Bayeux Tapestry](https://www.bayeuxmuseum.com/en/the-bayeux-tapestry/discover-the-bayeux-tapestry/what-is-the-tapestry-about/): stitched bands on pale linen. |
| Caravan Manuscript (`caravan-manuscript`) | `folio` | Manuscript leaves for African civs, Arabia, Persia, and The Ottomans. [Timbuktu manuscripts](https://artsandculture.google.com/project/timbuktu-manuscripts): laid paper, red and green headpieces, margin glosses, and tooled leather wallets. |
| Courier Slips (`courier-slips`) | `folio` | [Mughal court newsletters](https://royalasiaticcollections.org/akhbarat-archive/): one slip per story. |
| Woodcut Tidings (`woodcut-tidings`) | `folio` | Single sheet with a large headline and optional woodcut. [Hans Glaser’s 1561 Nuremberg news sheet](https://www.e-manuscripta.ch/zuzneb/wick/content/titleinfo/2723858): one prominent woodcut beside the lead. |
| Quayside Ledger (`quayside-ledger`) | `folio` | Ruled shipping list with paired briefs. [Lloyd’s List](https://assets.lloyds.com/media/fe594686-4cc1-4f4d-92ca-b013225d3cfb/Lloyd%27s_pocket_guide_v11Oct23.pdf): compact masthead and ruled entries. |
| Coffeehouse Half-Sheet (`coffeehouse-half-sheet`) | `folio` | Numbered half-sheet with an essay and paired notices. [Addison and Steele’s *The Spectator*](https://collections.soane.org/b5321): a numbered imprint, fine rules, and modest serif headlines. |
| Stargazer’s Almanack (`stargazers-almanack`) | `folio` | [Benjamin Banneker’s 1793 *Almanack and Ephemeris*](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_008): a turn gutter and celestial ornaments. |
| Steam-Press Broadsheet (`steam-press-broadsheet`) | `broadsheet` | [*The Illustrated London News*](https://www.loc.gov/pictures/item/95514551/): an engraved waterfront under the masthead, a ruled issue line, and a broad lead beside the first brief. |
| Brocade Picture News (`brocade-picture-news`) | `folio` | A title ribbon above unequal pairs of briefs, for East Asian civs. [Utagawa Yoshiiku’s *Showing the Flag*](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/showing-the-flag.html) supplies the ribbon, the winged bearers, and the vermilion frame. |
| Hawker’s Handbill (`hawkers-handbill`) | `folio` | Centered lead over pairs of distinctly framed notices. [*Gaceta Callejera*](https://www.metmuseum.org/art/collection/search/729891) supplies the slanted masthead and broken rules; [*La Paloma Azul*](https://www.metmuseum.org/art/collection/search/717634) supplies the pink stock. |
| Evening Extra (`evening-extra`) | `folio` | Banner headlines over a blackletter nameplate, then ruled columns of briefs. [*Evening World*](https://www.loc.gov/item/sn83030193/1911-03-25/ed-1/): condensed type and edition stamps. |
| Union Press Weekly (`union-press-weekly`) | `folio` | A heavy Roman nameplate and printer's cut above paired briefs. See [Union Press Weekly](#union-press-weekly). |
| Pink Market Sheet (`pink-market-sheet`) | `folio` | Salmon newsprint, boxed masthead ears, and ruled pairs of briefs with compact returns tables. See [Pink Market Sheet](#pink-market-sheet). |
| Tendril Monthly (`tendril-monthly`) | `folio` | Illustrated lead panel above the briefs. [Alfred Roller’s first cover for *Ver Sacrum*](https://artsandculture.google.com/asset/titelblatt-ver-sacrum-organ-der-vereinigung-bildenden-k%C3%BCnstler-%C3%96sterreichs-1898-jg-1-heft-1/NgGTFjIUaduJQQ): botanical art across the lead frame. |
| Telegram Form (`telegram-form`) | `folio` | Telegram form with boxed tabs and pairs of ruled briefs. [Western Union telegram](https://www.archives.gov/files/historical-docs/doc-content/images/zimmermann-telegram.pdf): service and filing boxes flank the nameplate above a typed dispatch. |
| Sunday Funnies (`sunday-funnies`) | `folio` | Split color nameplate, numbered panels of alternating widths, and a wordless margin strip. [*Little Nemo*’s Sunday comic pages](https://blogs.loc.gov/headlinesandheroes/2018/06/before-bang-pow-zap/): flat inks, lettered plates, and narrow gutters. |
| Pictogram Bulletin (`pictogram-bulletin`) | `folio` | Open briefs below a geometric nameplate. [Vienna’s Isotype statistical plates](https://isotyperevisited.org/2012/08/society-and-economy.php) inspired the keyed red crates above the analysis lead. |
| Glossy Photo Weekly (`glossy-photo-weekly`) | `folio` | Red nameplate and condensed headlines after the [first issue of *LIFE*](https://www.life.com/history/lifes-first-ever-cover-story-building-the-fort-peck-dam-1936/). A photograph can anchor four briefs. Text-only editions use the full grid. |
| Asymmetric Grid (`asymmetric-grid`) | `folio` | [*Neue Grafik*](https://www.lars-mueller-publishers.com/neue-grafiknew-graphic-designgraphisme-actuel-1958-1965): numbered reports in uneven stacks, with a contents column on wide paper. |
| Darkroom Contact Sheet (`darkroom-contact-sheet`) | `folio` | Silver prints on charcoal film strips with numbered edges and one grease pencil outline. Analysis evidence gets its own print. See [Darkroom Contact Sheet](#darkroom-contact-sheet). |
| Cut-and-Paste Zine (`cut-and-paste-zine`) | `folio` | Briefs occupy uneven strips, with staggered starts and a few hand ruled dividers. See [Cut-and-Paste Zine](#cut-and-paste-zine). |
| Teletext Screen (`teletext-screen`) | `folio` | Broadcast headline strip and index of briefs with colored tabs and fixed width type. See [Teletext Screen](#teletext-screen). |
| Mission Console (`mission-console`) | `folio` | Mission Control readouts with an amber caution signal. See [Mission Console](#mission-console). |
| Endless Scroll (`endless-scroll`) | `feed` | A contemporary news timeline. See [Endless Scroll](#endless-scroll). |
| E-Paper Edition (`epaper-edition`) | `folio` | A matte screen with a numbered edition front and individual report pages. See [E-Paper Edition](#e-paper-edition). |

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

Each entry names the historical sources and explains the choices a template makes. Mark proposed directions as such until they are adopted. Credits and reuse terms cover the reference photos; templates draw their own artwork.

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

### Illuminated Town Book

These civic manuscripts show how scribes used colored initials and ruled space to organize public records.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Toulouse Capitouls register, 1375–1400](https://ica.themorgan.org/manuscript/128485) | The Morgan Library & Museum, MS M.717, fol. 1r. | Red and blue paragraph marks in tightly ruled entries, with illumination concentrated in the margin. |
| [Customary laws of Paternò, 1405](https://images.museumwnf.org/full/sharing_history/sh_partners/it_01_b/3.jpg) | Archivio di Stato di Catania, via Museum With No Frontiers. Reuse terms are not stated on the image. | A large colored initial introduces the text; smaller initials and red lettering separate the entries. |
| [Endres Tucher’s town building office book, 1464–1475](https://www.uni-bamberg.de/presse/pm/artikel/ausstellung-im-germanischen-nationalmuseum/) | Germanisches Nationalmuseum, on loan from the Paul Wolfgang Merkel Family Foundation. | A large blue and red initial, broad writing margins, and red rubrics in a working administrative manuscript. |

Use blackletter for the short title and Cardo for the running text. Frame the opening initial, then use simpler blue and red capitals and paragraph marks for later entries. A painted gilt vine on the left and a lighter red pen trail on the right carry the illumination down the sheet. Keep both visible on phones. Let the margins carry the stronger wear and keep the parchment quieter under the text. A small balance device identifies the register; ruled accounts align the figures on analysis pages.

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

## Rendering constraints

- Give every story one continuous column of text, including the lead. A lead can fill the row. Its body still reads straight down, even when art or evidence sits alongside it.
- Above 760 CSS pixels of paper width, pair briefs side by side, one story per column. Give a lead its own row above the briefs when the editor selects one. At narrower widths, stack the stories in reading order. For exceptions, see the [families table](#families-and-designs).
- Keep the issue's copy, links, votes, and evidence in reading order. At narrow widths, scale display type before shrinking body text. Use the margins in `vox-agents/src/newspaper/renderer/layout.ts` so the reader and export have the same geometry.
- Keep selected-tab decoration in browser reader mode. The game draws selection itself. Use `--vd-vote-background` when vote icons need their own background in the export.
- Draw dividers from the format’s materials, such as an incised clay rule or an etched line beside a palm leaf’s binding hole. Use paper, ink, and accent tokens for these marks. Keep textures light behind type and use local artwork for intricate motifs.
- Style figures through `vd-number` and names through `vd-name`. By default, names are underlined.
- Avoid CSS filters and give reader ornaments an export equivalent. For example, the inscription's fixed bottom frieze ends the exported page.
