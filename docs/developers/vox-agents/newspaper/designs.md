# Newspaper designs

A design supplies an issue's layout, type, colors, and ornaments. Its `label` describes the format in the browser menus, such as **Steam-Press Broadsheet**. Its `title` is the fallback printed masthead, such as *The Morning Ledger*. The design ID is the label in kebab case, such as `steam-press-broadsheet`. Labels name the format without real-world proper names; titles can carry real-world flavor, but never a modern brand or newspaper name. [Masthead rules](editorial.md#masthead-rules) can change the printed title. The [renderer](renderer.md) uses the saved presentation for browser reading and game export.

## Add or change a design

1. Add or edit a JSON entry in `vox-agents/newspaper/designs/`. Give it a format `label`, a printable `title`, and the renderer family, layouts, and page labels. Keep the design ID stable for overlays and archived issues. Set `when` and `weight` for the era and civilization where it fits. To target a civilization group from `constants.json`, use its shortcut, such as `self.is.westAsian`.
2. Reuse a family where possible. Put shared layout CSS under `vox-agents/newspaper/src/reader/families/` and scope it by `data-design`. Scope CSS specific to one publication design by `data-publication-design`. Import it after its family in `reader.css`. A new family also needs a presentation schema entry, layout defaults, and vote icons under `newspaper/public/assets/families/`.
3. Register any [artwork](#design-assets) and capture the updated front page from source with the command below. Open the image and inspect the design. Use a [replay PNG](replay.md#generate-examples-from-the-command-line) if you need to see a recorded issue.

### Capture design screenshots

**During design, the only test is to look at a fresh screenshot.** Generate it from source or capture the standalone HTML study in a browser. Skip builds and automated tests during the design pass. Record any programmatic issues you notice and fix them later.

```sh
npm run newspaper:screenshots -w vox-agents
```

The command uses installed Edge or Chrome to capture each stock layout's sample front page from source. It shows vote icons in the game's control positions. The default width is 1000 pixels; files go to `.tmp/newspaper-screenshots/<design>/<layout-id>.png`.

To capture the Steam-Press Broadsheet at phone width in a separate folder:

```sh
npm run newspaper:screenshots -w vox-agents -- --design steam-press-broadsheet --layout broadsheet --width 360 --output .tmp/newspaper-narrow
```

For a layout review, capture at 360, 1000, and 1200 pixels in separate folders. Check how the briefs pair and whether the titles and body text have enough room.

### Redesign an existing template

1. **Pair the baseline with historical references.** Keep the ordinary edition screenshot in `.tmp/newspaper-screenshots/<design>/`. Give GPT-6-Luna the design ID, the screenshot path, and the source listed under [Families and designs](#families-and-designs). Ask it to download authentic examples next to the screenshot and verify that each image opens. For a set of three, look for different clues: the material close up, the way an open artifact groups entries, and how its makers used pigment or ornament. Record each local filename, source URL, credit, license, and what to look for. Keep reference photos in `.tmp/` for comparison.
2. **Ask Claude Code for the first study.** Use Opus and give it the baseline, the reference images (viewable copies if large), and one output path beside them. Ask it to look at how the artifact was made, how it grouped entries, and where it used ornament. Let it choose the composition. The study should be a single offline HTML file with its styles and artwork inline. Keep the ordinary edition's copy and controls for comparison. Pair whole stories on wide paper and stack them in order at 360 px. Include the full set of news icons in the assignment, with a little swatch sheet for the categories missing from the sample stories. See the [Papyrus prompt](#claude-code-prompt-for-winged-sun-papyrus) for the original study brief.
3. **Open fresh screenshots of the study.** Look at wide and narrow versions. Check whether the historical cues come through, the first story starts near the top, and the text and controls read clearly. Use the screenshots to discuss and revise the design before changing the template.
4. **Have Codex port the approved study and compare the screenshots.** Reuse the reader's existing structure and controls where possible. Capture the ordinary, breaking, and analysis layouts before and after the change at 1200 px for game width and 360 px for narrow reading. Use separate output folders. If the shared sample stories pull the design out of period, also look at an issue with period copy and a civilization masthead.

For a parallel batch, give each study its own template and screenshot folder. Start the next reference and study while Codex ports the previous one. Keep edits to a template's styles and assets where possible, and review a shared renderer change separately if several designs need it.

**Space and legibility.** Minimize the blank space above the masthead and keep the masthead short so the stories start sooner. Let ornament do double duty as a border or a divider. At the same paper width, compare how far down the first headline starts before and after the change. Keep story text conspicuous: use dark ink and lighten any watermark or texture that competes with it. Check at narrow width before shrinking body text to save space.

**Type.** Compare fonts on the same copy and surface. Look at the shape and weight of the headlines, how much copy fits in each line, and whether links and numbers still stand out. Use the artifact's writing as a reference for stroke and rhythm. Where the news is in English, pick a legible Latin face and keep invented marks separate from historical writing.

**Make ornament part of the page.** Start with how the reference arranges pictures, writing, and divisions. Give its most recognizable visual features enough room to shape the news. Hide the English temporarily and ask whether the page still suggests that specific artifact at wide and narrow widths. Improve the type and surface once the composition works. Pale grain, a good serif, and small illustrations did not make the second Painted Screenfold study read as Maya.

**Controls.** Make tabs and vote marks look like part of the artifact. For example, on bronze, cut the plus and minus into the writing plate with a darker mark for a selected vote. Keep the shapes easy to read and leave room to click around the marks.

**News type icons.** Draw a separate SVG for each category in the template's own visual style, with shapes that stay distinct at reading size. When porting, use the shared tag selection in `story.ts`. It picks one icon for the headline in every layout. The priority is military, congress, science, religion, culture, trade, economy, cities, domestic, international, then politics. For example, a story tagged both `trade` and `international` uses the trade mark. The older `foreign` tag counts as international. Try mixed and untagged stories, and give icons that identify a topic an accessible label.

**Pilot: Cuneiform Tablet.** Compare `entries.png`, `reference-babylonian-chronicle.jpg`, and `tablet-study.html` in `.tmp/newspaper-screenshots/cuneiform-tablet/`. The [British Museum's Babylonian Chronicle photo](https://artsandculture.google.com/asset/the-life-and-times-of-nebuchadnezzar-ii/6AFSiGg9EQkQ7Q?hl=en) suggested the uneven clay rim, pressed wedges, and a scored rule across each pair of briefs. The same clay surface spans the header and stories. The first port brought the ordinary layout's first headline up by 64 px at 1200 px and 52 px at 360 px.

Claude Code Opus added a distinct wedge sign for each of the 11 news categories and a subdued fallback. Small clusters flank the masthead and footer stamps without adding a row. The `signs-1200` and `signs-360` folders show the three layouts. In the wide folder, `persepolis-topics.png` shows all 11 signs and the untagged fallback in a sample issue of *The Persepolis Tablets*.

**Winged-Sun Papyrus.** Compare `folio.png`, `reference-nakht-chapel.jpg`, and `papyrus-study-claude.html` in `.tmp/newspaper-screenshots/winged-sun-papyrus/`. The [Met's facsimile of Nakht's offering chapel](https://www.metmuseum.org/art/collection/search/548438) suggested a lotus frieze and stacked bands in teal, terracotta, and ochre. The port follows Claude's study with a pale plaster wash, painted columns between brief pairs, and a winged sun beside the title. The masthead takes one row at game width, putting the first headline 92 px from the top. All three layouts are in the before and after folders. The after folders also include a sample issue of *The Nubian Ledger*.

Papyrus uses a painted mark beside each headline, such as a house for domestic news or a riverboat for trade. Untagged headlines get a decorative lotus. See `topic-icons.png` for the set and the `topics-360` and `topics-1200` folders for examples in print.

**Cracked Oracle Shell.** Compare the original `folio.png`, `reference-shang-oracle-bone.jpg`, and the adopted `oracle-shell-study-2.html` in `.tmp/newspaper-screenshots/cracked-oracle-shell/`. The [Smithsonian's inscribed turtle plastron](https://asia-archive.si.edu/object/F1985.35/) suggested the uneven shoulders, broken foot, and incised seams. The template paints one continuous bone surface behind the header and stories. It uses a subset of [Peichao Qin's Oracular typeface](https://oracular.azurewebsites.net/glyphs/download) for the incised signs and SVG glyph outlines for the news icons. The font license is in `vox-agents/newspaper/public/assets/licenses/oracular-OFL.txt`.

The `after-1200` and `after-360` folders show all three layouts and a sample issue of *Jiǎgǔ of Yin*. For textured designs, also capture a tall page, since a short screenshot can hide a hard tile seam. See `yin-long.png` in the narrow capture folder for the long shell example.

**Forum Bronze.** Compare `account.png`, `reference-roman-bronze.jpg`, and `forum-bronze-study.html` in `.tmp/newspaper-screenshots/forum-bronze/`. The [Met's Roman votive tablet](https://www.metmuseum.org/art/collection/search/251144) suggested the winged plaque, fastening holes, and patina. The port keeps the study's pale tinned writing plate, punched rules, and cord between rows. The glossy vote studs became flat incised plus and minus marks, and each news category has its own inlaid sign. See the `after-1200` and `after-360` folders for the three layouts and a sample issue of *Public Notices of Rome*.

**Bound Palm Leaves.** The first study, `bound-palm-leaves-study.html`, used the painted rosettes, red ruling, and worn edges of the [Met's Bengal palm leaf folio](https://www.metmuseum.org/art/collection/search/74850). The comparison files, including the original `bound-leaves.png`, are in `.tmp/newspaper-screenshots/bound-palm-leaves/`.

The adopted second study, `bound-palm-leaves-study-2.html`, puts each story pair on one leaf and ties the cover and leaves together with a central cord. A painted tree and a lotus mark the binding holes; at 360 px those panels turn into horizontal dividers. A lead has its own leaf. The reader uses the shared vote symbols inside etched outlines. Compared at 1000 px, the first headline begins about 100 px higher than in the original. See `after-1200` and `after-360` for all three layouts. `majapahit-topics.png` shows all 11 marks and the untagged fallback on the page, and `majapahit-long.png` shows the grain through a long first leaf.

The additional reference photos sit in the same folder:

| File | What to look at |
| --- | --- |
| `reference-second-bound-stack.jpg` | Dark leaf edges, decorated boards, and cord loops. [Tropenmuseum, TMnr 0-440](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Handschrift_op_112_vellen_lontar_met_versierde_houten_schutbladen_TMnr_0-440.jpg), CC BY-SA 3.0. |
| `reference-second-wajang-binding.jpg` | A bamboo cover tied over thin illustrated leaves. [Tropenmuseum, TMnr 1345-3](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Wajangfiguren_op_tien_vellen_lontarblad_met_bamboe_schutbladen_TMnr_1345-3.jpg), CC BY-SA 3.0. |
| `reference-second-krishna-radha.jpg` | A chipped painted folio from Odisha, with trees and red dividers. [Rijksmuseum, RP-T-1993-238(R)](https://commons.wikimedia.org/wiki/File:Twee_panelen_met_Krishna_en_Radha_in_gesprek,_in_het_rechterpaneel_viervoudig_naast_elkaar_gezet_als_een_fries,_RP-T-1993-238%28R%29.jpg), public domain. |

**Painted Screenfold.** The baseline and all three references sit in `.tmp/newspaper-screenshots/painted-screenfold/`. Begin with the Maya page for surface and brushwork, then compare how the other manuscripts divide scenes and show their folds.

| File | What to look at | Source and credit |
| --- | --- | --- |
| `reference-dresden-codex-21.png` | Page 21 of the Maya Dresden Codex, c. 1200 to 1250. Thin red ruling, black brush outlines, and paint worn off the pale writing surface. | [Dresden Codex, Library of Congress](https://www.loc.gov/resource/gdcwdl.wdl_11621/?sp=21&st=image). Maya scribe, held by the Saxon State and University Library. [Image record, Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Dresden_Codex_21.png). |
| `reference-codex-borgia-page-54.jpg` | Page 54 of the pre-Columbian Codex Borgia. Narrow red paths and dotted cells separate blocks of yellow, red, and black paint. | [Vatican Library manuscript](https://digi.vatlib.it/view/MSS_Borg.mess.1). Unknown artist, image from the 1898 facsimile via FAMSI. [Image record, Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Codex_Borgia_page_54.jpg). |
| `reference-codex-zouche-nuttall-open.jpg` | An open display of the Postclassic Mixtec Tonindeye (Zouche-Nuttall) Codex. The angle shows how the folds carry the painted panels around a bend. | [Michel wal's British Museum photograph](https://commons.wikimedia.org/wiki/File:Codex_Zouche-Nuttall_01.jpg), [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). |

Opus's `painted-screenfold-study.html` uses dotted rules and small painted scenes below the headlines. The second study, `painted-screenfold-study-2.html`, takes its lead from the Dresden page. Thin red rules sit a little out of line across the fold. Brush figures sit in the margins of the prose. Clay gray wear gathers by the fold and the edges of the muted chalk ground. The 11 topic marks and quiet fallback use black and red outlines drawn for the study. Both studies are separate from the stock template.

The second study's [Alegreya](https://github.com/huertatipografica/Alegreya) fits the masthead at 360 px. Open it with `?font=literata` for the comparison with [Literata](https://github.com/googlefonts/literata). Both fonts are embedded with their SIL Open Font Licenses. The owner found the result less recognizably Maya than the first study: restrained illustrations and regular English columns made it look like a general book. The third brief, `_claude-assignment-3.txt`, asks Opus to give painted scenes and clusters of invented signs real space inside the Dresden Codex's stacked registers.

**Knotted Cord Account.** Compare the baseline `hanging-records.png` and the three museum views in `.tmp/newspaper-screenshots/knotted-cord-account/`. The full view establishes the shape of the carrier and its hanging groups. The details show what individual cords, knots, and dyes look like. Keep the museum photos as local references; draw the study's cords and marks from scratch.

| File | What to look at | Source and credit |
| --- | --- | --- |
| `reference-smithsonian.jpg` | Inka khipu in full. Groups of different lengths hang from one irregular carrier cord. | [National Museum of the American Indian, Smithsonian Institution, 14/3866](https://americanindian.si.edu/exhibitions/infinityofnations/andes/143866.html). See the [museum's terms for personal or classroom use](https://americanindian.si.edu/explore/collections/archive/digital-image-requests). |
| `reference-maxwell-closeup.jpg` | Close view of the wrapped knots and the red and green strands. | [Maxwell Museum of Anthropology, MMA 2000.6.1](https://maxwellmuseum.unm.edu/maxwell-at-home/objects/object-monday-inka-khipu). The [museum's FAQ](https://maxwellmuseum.unm.edu/about/frequently-asked-questions) asks for permission to reproduce object photos. |
| `reference-british-mottled.jpg` | A close view of pale and dark fibers twisted into one cord, with a worn knot. | [British Museum, Am1937,0213.84](https://www.britishmuseum.org/collection/object/E_Am1937-0213-84). Reuse terms for this photo are unverified. |

The adopted `knotted-cord-account-study.html` hangs stories from one cotton carrier. Long knots mark headlines, short knots mark paragraphs, and a thinner branch ties off an earlier report. At 360 px the cords share one gutter and peel away as each story ends. In a wide edition with a full-width lead, a side cord branches off below the lead to carry the right set of briefs and keep the copy clear. The ledger uses a snapped stub for the missing record. These conventions were invented for Vox Deorum. The cloth spans the whole page.

At 1000 px the first headline starts about 100 px higher than in the baseline. The `after-1200` and `after-360` folders show the three layouts. `cusco-topics.png` shows all 11 topic marks and the untagged fallback, `cusco-trade.png` shows a section switch, and `cusco-long.png` shows a long first story and both selected vote styles. The original Opus brief is `_claude-assignment.txt`.

**Steam-Press Broadsheet.** The baseline `broadsheet.png` and the three references are in `.tmp/newspaper-screenshots/steam-press-broadsheet/`. All three scans come from the Library of Congress Prints and Photographs Division, which lists no known restrictions on publication for them.

| File | What to look at |
| --- | --- |
| `reference-illustrated-london-news-front-1842.jpg` | Illustrated masthead, single issue line, and three tightly ruled columns in [the first issue of *The Illustrated London News*, 14 May 1842](https://www.loc.gov/pictures/item/95514551/). |
| `reference-frank-leslie-john-brown-1859.jpg` | Main engraving with type set close around it, from [*Frank Leslie's Illustrated Newspaper*, 19 November 1859](https://www.loc.gov/item/2007683549/). The engraved portrait follows Martin M. Lawrence's photograph. |
| `reference-illustrated-newspaper-making-1856-full.jpg` | Hatched shadows and small cuts inserted within columns, in [*How Illustrated Newspapers Are Made*, 2 August 1856](https://www.loc.gov/resource/cph.3c21643/). |

#### Claude Code prompt for Winged-Sun Papyrus

This is the original prompt for Opus, which built `papyrus-study-claude.html` as a second study. For a first study, provide the baseline and reference and omit the earlier HTML input. The smaller reference in this prompt was a scratch copy of the same museum image.

```text
Work in F:/vox-deorum/vox-deorum on one independent design sketch for Vox Deorum's Winged-Sun Papyrus newspaper. Read only these inputs:
- F:/vox-deorum/vox-deorum/.tmp/newspaper-screenshots/winged-sun-papyrus/papyrus-study.html (first HTML demo, including its four sample stories)
- F:/vox-deorum/vox-deorum/.tmp/newspaper-screenshots/winged-sun-papyrus/folio.png (current production baseline)
- F:/vox-deorum/vox-deorum/.tmp/newspaper-screenshots/winged-sun-papyrus/reference-nakht-chapel.jpg (The Met's facsimile of Nakht's offering chapel; consult if the CLI supports viewing it; at 4.6 MB)
- F:/vox-deorum/vox-deorum/.tmp/newspaper-screenshots/winged-sun-papyrus/_nakht-claude-preview.jpg (smaller copy of the same image; use this first).
Write only F:/vox-deorum/vox-deorum/.tmp/newspaper-screenshots/winged-sun-papyrus/papyrus-study-claude.html. The user wants a more stylish reimplementation, use your own composition and art direction. Use the painted horizontal registers, lotus bands, limited pigment (teal, terracotta, ochre) and overall visual character as starting points. Design for a historical artifact with distinctive details and not a modern web page with texture. You may draw your own inline SVG. Aim for immediate visual difference from the original sketch while being useful as a newspaper. Keep the upper margin minimal, the masthead short, and body text conspicuous against quiet texture. Use the same four articles and labels The Register and Trade for side-by-side comparisons, pair on wide paper (over 760 px) and stack in order at narrow widths (check conceptually at 360 px), keep one continuous text column per story, and retain recognizable navigation, story links and sample vote affordances. Output one self-contained offline HTML with no external dependencies. Keep the code simple; if adding functions, provide a brief purpose comment. Write plain language without em dashes. Do not run shell / tests; Codex will verify.
Stay within the assigned paths and task. Preserve unrelated edits. Do not change Git state, delegate further, or access secrets. Report blocked actions and uncertainty instead of attempting workarounds. Return the affected paths and evidence for each acceptance criterion.
```

### Which design runs

Once there are enough stories to publish, the editor draws among designs with positive weight, a printable fallback title, and an eligible layout for the edition. An eligible design competes when its weight is at least half the strongest one. A competitive design stays for its first three published issues, then joins a weighted draw at each check. After six issues, the next draw leaves it out if another competitive design is eligible. Skipped checks do not advance the run.

Use `when` to rule out a format that would be out of place. Knotted Cord Account, for example, fits the South American civs from Ancient through Renaissance, with extra weight for The Inca. Keep a general option for each era and a fallback if the era is missing. Use the catalogue audit to compare choices across civs. Use `designSelection` in the [CLI replay audit](replay.md#iterate-on-a-rule-or-overlay) to see what happened in a recorded game.

The [editor](editorial.md#pages-and-designs) fills the front with four briefs and an optional lead, and each section with 2 or 4 briefs and an optional lead. Layouts choose how those stories look. Breaking layouts are for the front only. Each design needs an unconditional ordinary and breaking layout with positive constant weights. Resizing rearranges the same articles.

### Audit coverage by civilization and era

From the repository root with workspace dependencies installed, build MCP with `npm run build -w mcp-server`, then run:

```sh
npm run newspaper:audit-designs
npm run --silent newspaper:audit-designs -- --json
```

The report shows which civs have few choices, which designs fall below the draw cutoff, and which groups get choices that a generic civ cannot draw or gets at a lower weight. The JSON includes each eligible design's raw and draw weights by civ and era. Add `--breaking` to check a breaking front instead of a regular one.

The audit uses the stock catalogue and a synthetic opening issue with a known civ, no ideology, and no game events or prior issues. It measures the draw pool. Use replay to study publication frequency and mastheads.

### Design assets

Declare built-in images and ornaments in the design's `assetDefinitions`. The registered ID joins the design and local IDs: Steam-Press Broadsheet's `harbour` becomes `steam-press-broadsheet.harbour`. Overlays and saved issues refer to these bundled IDs. Keep an ID if an existing issue still uses it.

1. Place the file under `vox-agents/newspaper/public/assets/designs/<design id>/`.
2. Give its definition a unique local ID, kind (`image` or `ornament`), media type, dimensions, license, and attribution. Set `path` to a relative path starting with `assets/`, such as `assets/designs/steam-press-broadsheet/harbour.png`. Omit dot segments and URL syntax.
3. Reference the registered ID in `presentation.assets.ornamentAssetId` or in an article's `image.assetId`. An article image requires `altText` and can also have a caption.
4. When packaging the approved design, run `npm run build:newspaper -w vox-agents` to bundle the declarations and copy the assets.

## Families and designs

A renderer family supplies the shared structure. A design can give it a distinct composition without changing the reader's article and interaction model. The references below identify techniques to borrow.

| Stock design | Family | Layout and source |
| --- | --- | --- |
| Forum Bronze (`forum-bronze`) | `inscription` | Framed, centred notice board. Roman *Acta Diurna*, Pompeii election notices, Trajan’s Column capitals, and a [bronze *tabula ansata*](https://metmuseum.org/art/collection/search/251144) for the masthead panel. |
| Cracked Oracle Shell (`cracked-oracle-shell`) | `folio` | A broken [turtle plastron](https://asia-archive.si.edu/object/F1985.35/) with incised seams and oracle bone signs, for East Asian civs. |
| Cuneiform Tablet (`cuneiform-tablet`) | `folio` | Clay tablet with paired entries for West Asian civs. [Babylonian Chronicle tablets](https://artsandculture.google.com/asset/the-life-and-times-of-nebuchadnezzar-ii/6AFSiGg9EQkQ7Q?hl=en): an uneven rim, a pressed wedge stamp, and scored rules across each pair. |
| Winged-Sun Papyrus (`winged-sun-papyrus`) | `folio` | Stacked painted registers for North African civs. [Nakht’s chapel](https://www.metmuseum.org/art/collection/search/548438): lotus friezes, painted columns, and a winged sun over a pale plaster wash. |
| Scented Court Letters (`scented-court-letters`) | `folio` | Letters on dyed paper. [Gen’ei poetry manuscript](https://emuseum.nich.go.jp/detail?content_base_id=100171&content_part_id=000&langId=en): violet dye, washi fibers, and a folded slip at the foot. |
| Bound Palm Leaves (`bound-palm-leaves`) | `folio` | Bound leaves for India, Siam, and Indonesia. [Bengal palm leaf folio](https://www.metmuseum.org/art/collection/search/74850): a painted cover, worn leaf edges, and a central binding hole between each pair of briefs. |
| Painted Screenfold (`painted-screenfold`) | `folio` | Accordion panels for The Maya and The Aztecs. [Dresden Maya Codex](https://www.slub-dresden.de/en/explore/manuscripts/the-dresden-maya-codex/content): fold marks and red ruling, repeated in the breaking and analysis bands. |
| Knotted Cord Account (`knotted-cord-account`) | `folio` | Reports hanging from a shared cord, for South American civs. [Inka khipu](https://dma.org/art/collection/object/5328374): hanging strands divide wide reports and mark the start of narrow ones. |
| Winter Count Hide (`winter-count-hide`) | `folio` | Painted hide for North American and steppe civs. [Lone Dog’s winter count](https://centerofthewest.org/2015/12/05/treasures-lone-dogs-winter-count/): a spiral of yearly pictographs, bordered with bead rows after [Haudenosaunee wampum](https://www.onondaganation.org/culture/wampum). |
| Stamped Bark Cloth (`stamped-bark-cloth`) | `folio` | Stamped bands for Southeast Asian and Pacific civs. [Tongan ngatu](https://collections.tepapa.govt.nz/object/83325): beaten bark and stamped triangles, with a [Marshallese rebbelib stick chart](https://www.metmuseum.org/art/collection/search/311297) for the ornaments. |
| Serpent Runestone (`serpent-runestone`) | `folio` | Carved stone over vellum for Northwestern European civs. [Jelling monuments](https://en.natmus.dk/historical-knowledge/denmark/prehistoric-period-until-1050-ad/the-viking-age/the-monuments-at-jelling): red serpent bands and interlace. |
| Imperial Purple Codex (`imperial-purple-codex`) | `folio` | Gold and silver letters on purple vellum for Southern, Central, and Eastern European civs. [Rossano Gospels](https://artsandculture.google.com/story/9wXBYc45V5WHdA): dyed parchment and gilt panels. |
| Illuminated Town Book (`illuminated-town-book`) | `folio` | Ruled vellum with short notices. [Hours of Catherine of Cleves](https://www.themorgan.org/manuscript/76941): gilt initials and ruled notices. |
| Embroidered Frieze (`embroidered-frieze`) | `folio` | Centered lead above a band of briefs. [Bayeux Tapestry](https://www.bayeuxmuseum.com/en/the-bayeux-tapestry/discover-the-bayeux-tapestry/what-is-the-tapestry-about/): stitched bands on pale linen. |
| Caravan Manuscript (`caravan-manuscript`) | `folio` | Manuscript leaves for African civs, Arabia, Persia, and The Ottomans. [Timbuktu manuscripts](https://artsandculture.google.com/project/timbuktu-manuscripts): laid paper, red and green headpieces, margin glosses, and tooled leather wallets. |
| Courier Slips (`courier-slips`) | `folio` | [Mughal court newsletters](https://royalasiaticcollections.org/akhbarat-archive/): one slip per story, with its observation turn in a ruled margin. |
| Woodcut Tidings (`woodcut-tidings`) | `folio` | Single sheet with a large headline and optional woodcut. [Hans Glaser’s 1561 Nuremberg news sheet](https://www.e-manuscripta.ch/zuzneb/wick/content/titleinfo/2723858): one prominent woodcut beside the lead. |
| Quayside Ledger (`quayside-ledger`) | `folio` | Ruled shipping list with paired briefs. [Lloyd’s List](https://assets.lloyds.com/media/fe594686-4cc1-4f4d-92ca-b013225d3cfb/Lloyd%27s_pocket_guide_v11Oct23.pdf): compact masthead and ruled entries; the wide lead puts its headline beside the text. |
| Coffeehouse Half-Sheet (`coffeehouse-half-sheet`) | `folio` | Numbered half-sheet with an essay and paired notices. [Addison and Steele’s *The Spectator*](https://collections.soane.org/b5321): a numbered imprint, fine rules, and modest serif headlines. |
| Stargazer’s Almanack (`stargazers-almanack`) | `folio` | [Benjamin Banneker’s 1793 *Almanack and Ephemeris*](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_008): a turn gutter and celestial ornaments. Put the lead first, then briefs by observation turn, with undated briefs last. |
| Steam-Press Broadsheet (`steam-press-broadsheet`) | `broadsheet` | Ruled multi-column print page. Masthead ears from *The Illustrated London News*, as on its [9 June 1855 front page](https://emuseum.vassar.edu/objects/10134/the-illustrated-london-news-june-9-1855-front-page-p-56), and *Harper’s Weekly*; *The Times* rules, and *Le Petit Journal* for breaking news. |
| Brocade Picture News (`brocade-picture-news`) | `folio` | Framed lead above paired briefs, for East Asian civs. [Utagawa Yoshiiku’s 1870s news print for *Tokyo Nichi Nichi Shinbun*](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/showing-the-flag.html): a ribbon title and a lead frame that works with or without art. |
| Hawker’s Handbill (`hawkers-handbill`) | `folio` | Centered lead over pairs of ruled notices. [José Guadalupe Posada’s *Gaceta Callejera*](https://www.metmuseum.org/art/collection/search/729891): a tight serif headline and buff letterpress paper. |
| Evening Extra (`evening-extra`) | `folio` | Full-width headline over two columns of briefs. [*Evening World*](https://www.loc.gov/item/sn83030193/1911-03-25/ed-1/): condensed type and heavy rules, red for the breaking lead. |
| Tendril Monthly (`tendril-monthly`) | `folio` | Illustrated lead panel above the briefs. [Alfred Roller’s first cover for *Ver Sacrum*](https://artsandculture.google.com/asset/titelblatt-ver-sacrum-organ-der-vereinigung-bildenden-k%C3%BCnstler-%C3%96sterreichs-1898-jg-1-heft-1/NgGTFjIUaduJQQ): botanical art across the lead frame. |
| Telegram Form (`telegram-form`) | `folio` | Telegram form with boxed tabs and pairs of ruled briefs. [Western Union telegram](https://tile.loc.gov/storage-services/service/mss/mss65570/ms/s6/55/70/-0/16/09/mss65570-01609/mss65570-01609.pdf): routing boxes, a turn field, and a typewritten headline strip. |
| Sunday Funnies (`sunday-funnies`) | `folio` | Broad lead panel above smaller color panels. [*Little Nemo*’s Sunday comic pages](https://blogs.loc.gov/headlinesandheroes/2018/06/before-bang-pow-zap/): flat colors, narrow gutters, and varied panel sizes. |
| Pictogram Bulletin (`pictogram-bulletin`) | `folio` | Statistical plate above the lead text. [Vienna’s Isotype statistical plates](https://isotyperevisited.org/2012/08/society-and-economy.php): evidence above the lead; percentage bars leave missing values blank. |
| Glossy Photo Weekly (`glossy-photo-weekly`) | `folio` | Picture weekly with a tinted masthead and compact briefs. [first issue of *LIFE*](https://www.life.com/history/lifes-first-ever-cover-story-building-the-fort-peck-dam-1936/): monochrome cover art, such as Paul Vanderbilt’s [1938 harbor photograph](https://www.loc.gov/item/2017868572/). A large headline works on its own. |
| Asymmetric Grid (`asymmetric-grid`) | `folio` | Two story stacks on the ordinary front and paired stories in sections. [*Neue Grafik*](https://www.lars-mueller-publishers.com/neue-grafiknew-graphic-designgraphisme-actuel-1958-1965): an asymmetric front with two stories on the left. Section briefs pair on wide paper. |
| Darkroom Contact Sheet (`darkroom-contact-sheet`) | `folio` | Enlarged lead frame with one column of text above smaller frames. [Peter Hujar’s darkroom contact sheets](https://www.themorgan.org/blog/peter-hujars-contact-sheets-record-keeping-and-ephemeral-proof): silver frames, charcoal gutters, and a separate frame for analysis evidence. |
| Cut-and-Paste Zine (`cut-and-paste-zine`) | `folio` | Briefs pair on wide pages. A lead spans both columns. [Photocopied punk fanzines](https://exhibits.library.cornell.edu/punkfest/feature/rise-of-the-fanzines) inspired the cut paper headlines and lime highlights. |
| Teletext Screen (`teletext-screen`) | `folio` | Broadcast headline strip and index of briefs. [BBC’s Ceefax screens](https://downloads.bbc.co.uk/rd/pubs/archive/pdffiles/engineering/bbc_engineering_111.pdf#page=8): colored tabs, fixed-width type, and a red breaking strip. |
| Mission Console (`mission-console`) | `folio` | Framed readouts on a dark field. [Apollo Mission Control](https://www.nasa.gov/johnson/history/apollo-mcc-restoration/) consoles, ISS laptop displays, and glass cockpit panels, with an amber strip for caution alerts. |
| Endless Scroll (`endless-scroll`) | `feed` | Full-width timeline. Social timelines such as [Bluesky](https://bsky.app): round avatars, bylines, and actions below a post. Wide posts can place photos or data beside the text. |

Stock designs offer ordinary, breaking, and analysis layouts. A breaking page emphasizes the lead. Most analysis layouts put evidence beside the story on wide sheets and below it on narrow sheets.

Endless Scroll shows each known observation turn before the thumbs-up button. Telegram Form, Quayside Ledger, and Teletext Screen put it near the headline. These designs keep the editor's story order. Telegram Form also labels the edition's cutoff in its masthead. Courier Slips and Stargazer’s Almanack have dedicated date fields and show **Undated** when no turn was recorded.

## Rendering constraints

- Give every story one continuous column of text, including the lead. A lead can fill the row. Its body still reads straight down, even when art or evidence sits alongside it.
- Above 760 CSS pixels of paper width, pair briefs side by side, one story per column. Give a lead its own row above the briefs when the editor selects one. At narrower widths, stack the stories in reading order. For exceptions, see the design table and the examples in **Mockups**.
- Keep the issue's copy, links, votes, and evidence in reading order. At narrow widths, scale display type before shrinking body text. Use the margins in `vox-agents/src/newspaper/renderer/layout.ts` so the reader and export have the same geometry.
- Keep selected-tab decoration in browser reader mode. The game draws selection itself. Use `--vd-vote-background` when vote icons need their own background in the export.
- Draw dividers from the format’s materials, such as an incised clay rule or an etched line beside a palm leaf’s binding hole. Use paper, ink, and accent tokens for these marks. Keep textures light behind type and use local artwork for intricate motifs.
- Style figures through `vd-number` and names through `vd-name`. By default, names are underlined.
- Avoid CSS filters and give reader ornaments an export equivalent. For example, the inscription's fixed bottom frieze ends the exported page.
