# Newspaper design decisions

This page records each stock design's visual direction and source provenance. It is for the designer changing one format and the project owner reviewing that change. For how to study, add, and render a design, see [designs](designs.md), which holds the [families table](designs.md#families-and-designs), the [rendering options](designs.md#rendering-options), and the rules shared by all designs.

## How to read a section

Each section opens with the design's defining choice, then its sources, then the decisions a maintainer could undo by mistake: fallbacks, game and browser differences, width exceptions, and labels a design prints or leaves out.

- **Sources.** Reference images guide original artwork; they are not shipped unless a section names a bundled asset. Credits and reuse terms are recorded per source as each source states them, and they differ between sources.
- **Shipped behavior and direction.** Statements about the rendered newspaper describe what the design's [styles](../../../../../vox-agents/newspaper/src/reader/families/) and [catalogue entry](../../../../../vox-agents/newspaper/designs/) do now; read those files for runtime detail. Statements about a source record where an idea came from.
- **Widths.** Widths are CSS pixels of the newspaper container. 360 px is the narrow width used to compare designs in screenshots; each design changes layout at its own breakpoints. "Browser" means the reader page, and "game" means the exported page shown in Civilization V.

## Designs at a glance

The table lists every stock design with its tradition and main reference, so you can scan for a format by tradition.

| Design | Tradition | Main reference |
| --- | --- | --- |
| [Handprint Shelter](#handprint-shelter) | Rock painting | Cueva de las Manos |
| [Potsherd Dispatches](#potsherd-dispatches) | Writing on broken pottery | Ostraka from the Athenian Agora |
| [Scribe’s Roll](#scribes-roll) | Manuscript roll | Great Isaiah Scroll, columns 12 and 13 |
| [Cuneiform Tablet](#cuneiform-tablet) | Mesopotamian clay chronicle | British Museum Babylonian Chronicle tablets |
| [Winged-Sun Papyrus](#winged-sun-papyrus) | Egyptian painted chapel | Met facsimile of Nakht's offering chapel |
| [Cracked Oracle Shell](#cracked-oracle-shell) | Chinese oracle bone | Smithsonian inscribed turtle plastron |
| [Forum Bronze](#forum-bronze) | Roman votive bronze | Met Roman votive tablet |
| [Wax Dispatch Tablet](#wax-dispatch-tablet) | Roman wax diptych | British Museum wax diptych |
| [Bound Palm Leaves](#bound-palm-leaves) | South Asian palm-leaf manuscript | Met Bengal palm-leaf folio |
| [Painted Screenfold](#painted-screenfold) | Mesoamerican screenfold codex | Dresden Codex, page 21 |
| [Knotted Cord Account](#knotted-cord-account) | Andean khipu | National Museum of the American Indian khipu |
| [Scented Court Letters](#scented-court-letters) | East Asian court paper | Qing Grand Secretariat records |
| [Winter Count Hide](#winter-count-hide) | Plains winter count | Lone Dog's winter count |
| [Stamped Bark Cloth](#stamped-bark-cloth) | Tongan ngatu | Te Papa *Ngatu fuatanga* |
| [Serpent Runestone](#serpent-runestone) | Viking runestone | Original Jelling stone |
| [Imperial Purple Codex](#imperial-purple-codex) | Late antique purple codex | Rossano Gospels, folio 8v |
| [Illuminated Town Book](#illuminated-town-book) | Medieval civic register | Toulouse Capitouls register |
| [Embroidered Frieze](#embroidered-frieze) | Norman embroidery | Bayeux panorama |
| [Caravan Manuscript](#caravan-manuscript) | West African manuscript | Mamma Haidara Library folios |
| [Courier Slips](#courier-slips) | Mughal news slips | Mughal Akhbarat volume |
| [Woodcut Tidings](#woodcut-tidings) | German woodcut broadside | Glaser's Nuremberg sheet, 1561 |
| [Quayside Ledger](#quayside-ledger) | Shipping list | *Universal Asylum* Marine List, 1791 |
| [Coffeehouse Half-Sheet](#coffeehouse-half-sheet) | English essay sheet | *The Daily Courant*, 1702 |
| [Stargazer’s Almanack](#stargazers-almanack) | American almanac | Banneker's *Almanack*, 1793 |
| [Steam-Press Broadsheet](#steam-press-broadsheet) | Illustrated weekly | *Illustrated London News*, 1842 |
| [Brocade Picture News](#brocade-picture-news) | Meiji picture news | Yoshiiku's *Showing the Flag* |
| [Hawker’s Handbill](#hawkers-handbill) | Mexican street sheet | *Gaceta Callejera* no. 7 |
| [Evening Extra](#evening-extra) | American evening extra | *The Evening World*, 25 March 1911 |
| [Tendril Monthly](#tendril-monthly) | Vienna Secession journal | *Ver Sacrum*, January 1898 |
| [Telegram Form](#telegram-form) | Cablegram form | Anglo-American cablegram, 1897 |
| [Sunday Funnies](#sunday-funnies) | Early Sunday comics | *Little Nemo*, 14 February 1909 |
| [Pictogram Bulletin](#pictogram-bulletin) | Isotype plate | *Gesellschaft und Wirtschaft*, plate 88 |
| [Glossy Photo Weekly](#glossy-photo-weekly) | Photo weekly | *LIFE*, first issue |
| [Asymmetric Grid](#asymmetric-grid) | Swiss journal | *Neue Grafik* no. 1 |
| [Darkroom Contact Sheet](#darkroom-contact-sheet) | Photographer's contact sheet | *London 12* |
| [Cut-and-Paste Zine](#cut-and-paste-zine) | Punk fanzine | *Sniffin' Glue* no. 3 |
| [Teletext Screen](#teletext-screen) | Teletext service | BBC1 Ceefax page 100, 1983 |
| [Mission Console](#mission-console) | Mission control console | Apollo 11 at touchdown |
| [Endless Scroll](#endless-scroll) | Social feed | Bluesky Following feed |
| [E-Paper Edition](#e-paper-edition) | E-reader page | NRC front page on reMarkable |
| [Union Press Weekly](#union-press-weekly) | Labor weekly | *Industrial Freedom*, 22 April 1899 |
| [Pink Market Sheet](#pink-market-sheet) | Financial paper | *Financial Times*, 13 February 1888 |
| [Ottoman Official Gazette](#ottoman-official-gazette) | Ottoman gazette | *Takvim-i Vekayi* issue 1 |
| [Brazilian Lithographic Weekly](#brazilian-lithographic-weekly) | Brazilian illustrated weekly | *Revista Illustrada* no. 207 |
| [Constructivist Journal](#constructivist-journal) | Soviet constructivist journal | *LEF* no. 2 (1923) |
| [Painted Procession Panel](#painted-procession-panel) | Greek painted panel | Pitsa panel |
| [Zulu Letterpress Weekly](#zulu-letterpress-weekly) | Zulu newspaper | *Ilanga lase Natal*, 10 April 1903 |
| [Voyager’s Chart](#voyagers-chart) | Polynesian sea chart | Tupaia's chart |
| [Central Daily Press](#central-daily-press) | Republican Chinese daily | *Central Daily News*, 1928 |

## Handprint Shelter

An open rock face carries reports between shallow ledges, with hands stencilled in red ochre.

Sources: [Cueva de las Manos](https://commons.wikimedia.org/wiki/File:Cuevamanos1.JPG) for the clustered stencils (Maclemo, CC BY-SA 3.0), [El Castillo](https://commons.wikimedia.org/wiki/File:Panel_de_manos_de_la_cueva_del_Castillo.jpg) for the stone ledges (Gobierno de Cantabria, Gabinete de Prensa, CC BY 3.0 ES), and [Pettakere](https://commons.wikimedia.org/wiki/File:Hands_in_Pettakere_Cave.jpg) for the contrast of pigment and bare rock (Cahyo, CC BY-SA 3.0).

- **Material and ornament.** Pits and deep cracks cross the limestone, and irregular shelves separate the rows of stories. The hand stencils gather beside the nameplate and at the foot, leaving the writing field clear.
- **Type.** Hand lettering names the gathering place. Heavy Cinzel headlines stand above Vollkorn text.
- **Evidence.** Ochre bars show percentages. Missing observations have a label and no bar.

## Potsherd Dispatches

The title sits on a broken rim above a collection of pottery fragments, one per report.

Sources: [Agora ostraka](https://commons.wikimedia.org/wiki/File:Ostraka_in_the_Ancient_Agora_Museum_03.jpg) for the arrangement (Dorieo, CC BY-SA 4.0), [letters from Arad](https://commons.wikimedia.org/wiki/File:Letters_Ink_Written_on_Pottery_%2843217168051%29.jpg) for the broken edges (Gary Todd, CC0), [the Met’s ostracon 30.8.242](https://www.metmuseum.org/art/collection/search/557643) for ink on clay (public domain), and [a Themistocles ostrakon](https://commons.wikimedia.org/wiki/File:AGMA_Ostrakon_Th%C3%A9mistocle_1.jpg) for scratches through dark glaze (Marsyas, CC BY-SA 2.5).

- **Material.** Dark gaps show the thickness of the fired clay. Pale lettering picks out the glazed fragment.
- **Masthead.** A palmette and an olive spray flank the title on the rim.
- **Type.** Marcellus headings pair with Cardo text. The observation turn sits beside the incised vote marks when the record supplies one; otherwise the fragment prints no turn.

## Scribe’s Roll

One manuscript unrolls between curled edges, with a narrow strip of bare papyrus between the columns.

Sources: [columns 12 and 13 of the Great Isaiah Scroll](https://commons.wikimedia.org/wiki/File:1_QIsa_example_of_damage_col_12-13.jpg) for the gutter (Jb344tul, CC0), [British Library Papyrus 131, f. 10v](https://commons.wikimedia.org/wiki/File:BL_Papyrus_131-10v_Constitution_of_Athens.jpg) for torn fibres (public domain), and [the Met’s Imhotep papyrus, section 12](https://www.metmuseum.org/art/collection/search/551786) for the band of drawings above the text (public domain).

- **Material.** Overlapping reed strips, exposed backing and a frayed edge run across the sheet. The curls narrow on phones.
- **Ornament.** A heron and a boat frame the nameplate. Small red pen strokes mark the headlines.
- **Type.** Uncial Antiqua names the publication, Fondamento introduces each report and IM Fell English carries the account.

## Cuneiform Tablet

A chronicle tablet where pressed wedges and scored rules carry the issue, on one clay surface that spans the header and stories.

Source: the British Museum's [Babylonian Chronicle tablets](https://artsandculture.google.com/asset/the-life-and-times-of-nebuchadnezzar-ii/6AFSiGg9EQkQ7Q?hl=en), for the uneven clay rim and pressed wedges.

- **Ornament.** A scored rule crosses each pair of briefs, as the chronicle divides its entries.
- **Category marks.** Each of the 11 news categories has its own pressed wedge sign, with a subdued fallback for untagged stories.
- **Masthead.** Small sign clusters flank the masthead and the footer stamps without adding a row, which keeps the masthead short.

## Winged-Sun Papyrus

A painted chapel wall in three pigments, with a winged sun over the title and a lotus frieze between briefs.

Source: [the Met's facsimile of Nakht's offering chapel](https://www.metmuseum.org/art/collection/search/548438), for lotus friezes and stacked painted registers.

- **Material and ornament.** A pale plaster wash carries stacked bands in the chapel's limited pigments: teal, terracotta, and ochre. A lotus frieze, painted columns between brief pairs, and a winged sun beside the title decorate it.
- **Masthead.** Above 1080 px the masthead and section tabs share one compact row; narrower sheets stack them.
- **Category marks.** Each headline has a painted topic mark, such as a house for domestic news or a riverboat for trade. Untagged headlines get a lotus.

## Cracked Oracle Shell

An oracle shell where one continuous bone surface, with uneven shoulders, a broken foot, and incised seams, sits behind the header and stories.

Source: [the Smithsonian's inscribed turtle plastron](https://asia-archive.si.edu/object/F1985.35/).

- **Incised lettering.** The embedded Oracular Shell font draws the small incised signs before each section tab and along the foot of the page. It is a subset of [Peichao Qin's Oracular typeface](https://oracular.azurewebsites.net/glyphs/download) (© 2023 Peichao Qin), bundled under the SIL Open Font License in [oracular-OFL.txt](../../../../../vox-agents/newspaper/public/assets/licenses/oracular-OFL.txt).
- **Category marks.** Headline category signs are separate SVG drawings used as masks, one per news category, with a separate untagged sign as the fallback.

## Forum Bronze

A tinned bronze votive plate where punched rules and inlaid signs carry Roman civic notices.

Source: [the Met's Roman votive tablet](https://www.metmuseum.org/art/collection/search/251144), with a winged plaque, fastening holes, and patina.

- **Material.** A pale tinned writing plate with punched rules and a cord between rows. Each news category has its own inlaid sign.
- **Controls.** Votes are flat plus and minus marks incised into the plate, with a darker mark for a selected vote, so the controls belong to the bronze.

## Wax Dispatch Tablet

An open wooden diptych for Ancient and Classical Rome, where paired reports sit in two recessed wax fields.

Source: the [British Museum diptych](https://www.britishmuseum.org/collection/object/Y_EA29527) shows how the leaves join. London Museum's [fragment with wax](https://www.londonmuseum.org.uk/collections/v/object-754949/writing-tablet/) and [single leaf](https://www.londonmuseum.org.uk/collections/v/object-26583/writing-tablet/) show the depth of a recess and the placement of scratches and binding holes. The grain and wear are original artwork.

- **Material.** Fine, uneven growth lines run along each leaf and continue into the darker recess. The binding holes sit at the inner edges.
- **Layout.** A lead gets its own wide leaf; on a narrow screen the leaves stack in reading order.
- **Type.** The incised masthead is set in [Cinzel](https://github.com/NDISCOVER/Cinzel), whose square capitals draw on Roman monumental inscriptions. Reports stay in Alegreya.

## Bound Palm Leaves

Painted palm-leaf folios bound with cord and decorated boards. The template takes the painted rosettes, red ruling, and worn edges from the [Met's Bengal palm leaf folio](https://www.metmuseum.org/art/collection/search/74850), and the binding from these sources:

| Source | What to look at | Credit |
| --- | --- | --- |
| [Tropenmuseum, TMnr 0-440](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Handschrift_op_112_vellen_lontar_met_versierde_houten_schutbladen_TMnr_0-440.jpg) | Dark leaf edges, decorated boards, and cord loops. | CC BY-SA 3.0 |
| [Tropenmuseum, TMnr 1345-3](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Wajangfiguren_op_tien_vellen_lontarblad_met_bamboe_schutbladen_TMnr_1345-3.jpg) | A bamboo cover tied over thin illustrated leaves. | CC BY-SA 3.0 |
| [Rijksmuseum, RP-T-1993-238(R)](https://commons.wikimedia.org/wiki/File:Twee_panelen_met_Krishna_en_Radha_in_gesprek,_in_het_rechterpaneel_viervoudig_naast_elkaar_gezet_als_een_fries,_RP-T-1993-238%28R%29.jpg) | A chipped painted folio from Odisha, with trees and red dividers. | Public domain |

- **Grouping and binding.** Each pair of briefs shares one leaf, and a lead has its own leaf. A central cord ties the cover and leaves together. A painted tree and a lotus mark the binding holes; at 760 px and below those panels become horizontal dividers.
- **Controls.** Votes use the shared symbols inside etched outlines.

## Painted Screenfold

A folded painted codex where brush signs, red ruling, and painted tabs carry the news, even on text-only issues.

| Source | What to look at | Credit |
| --- | --- | --- |
| [Dresden Codex, page 21](https://www.loc.gov/resource/gdcwdl.wdl_11621/?sp=21&st=image), Maya, c. 1200 to 1250 | Thin red ruling, black brush outlines, and paint worn off the pale writing surface. Start here for surface and brushwork. | Maya scribe, held by the Saxon State and University Library. [Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Dresden_Codex_21.png) |
| [Codex Borgia, page 54](https://digi.vatlib.it/view/MSS_Borg.mess.1), pre-Columbian | Narrow red paths and dotted cells separating blocks of yellow, red, and black paint. | Unknown artist, 1898 facsimile via FAMSI. [Public Domain Mark 1.0](https://commons.wikimedia.org/wiki/File:Codex_Borgia_page_54.jpg) |
| [Tonindeye (Zouche-Nuttall) Codex](https://commons.wikimedia.org/wiki/File:Codex_Zouche-Nuttall_01.jpg), Postclassic Mixtec, open | How the folds carry painted panels around a bend. | Michel wal's British Museum photograph, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) |

- **Margins.** The left margin groups signs in dense clusters, while the right mixes open spacing, upright counts, and ochre forms. Both margins crop inward at phone width to keep the outer marks legible and give the text room.
- **Masthead and tabs.** A short masthead shares the top with painted tabs when it fits. The browser fills the active tab in vermilion.
- **Divisions.** Irregular red rules and a narrow fold separate news registers; the bottom has no decorative band.
- **Artwork.** The headline icons and margin signs are original drawings. The marks suggest Dresden's brushwork without assigning meanings to historical glyphs.

## Knotted Cord Account

An Inka khipu turned news page, with knots standing in for headlines and paragraphs. The photographed khipu below are references only. The cords and knots on the page are drawn from scratch as SVG by the reader, and none of these photographs is shipped.

| Source | What to look at | Credit and reuse |
| --- | --- | --- |
| [Inka khipu, National Museum of the American Indian, 14/3866](https://americanindian.si.edu/exhibitions/infinityofnations/andes/143866.html) | Groups of different lengths hanging from one irregular carrier cord. | [Personal or classroom use](https://americanindian.si.edu/explore/collections/archive/digital-image-requests) |
| [Maxwell Museum of Anthropology, MMA 2000.6.1](https://maxwellmuseum.unm.edu/maxwell-at-home/objects/object-monday-inka-khipu) | Wrapped knots and red and green strands. | [Permission needed to reproduce](https://maxwellmuseum.unm.edu/about/frequently-asked-questions) |
| [British Museum, Am1937,0213.84](https://www.britishmuseum.org/collection/object/E_Am1937-0213-84) | Pale and dark fibers twisted into one cord, with a worn knot. | Unverified |

- **Cords and knots.** Stories hang from one cotton carrier drawn over the whole page. Long knots mark headlines, short knots mark paragraphs, and a thinner branch ties off an earlier report. The cord and knot conventions are original to Vox Deorum.
- **Missing observations.** In the analysis ledger, a frayed fibre end marks a missing record. It is styled with the evidence table, separately from the drawn cords.
- **Width exceptions.** At 760 px and below the cords share one gutter and peel away as each story ends. With a full-width lead on wide paper, a side cord branches below the lead to carry the right-hand briefs and keep the copy clear.

## Scented Court Letters

An East Asian court sheet built from what Chinese, Japanese, and Korean court papers share: uncoated sheets, open margins, dark brush ink, and vermilion seals. The design is offered to East Asian civilizations in the Classical, Medieval, and Renaissance eras; China, Japan, and Korea get the same selection bonus. All share the fallback title *Letters from the Capital*, which becomes *Letters from* the civilization's capital when the game supplies one.

| Source | What to look at |
| --- | --- |
| [Qing Grand Secretariat records](https://museum.sinica.edu.tw/en/exhibitions/32/), Academia Sinica | Dark writing and a square vermilion impression on a warm sheet with open margins. |
| [Fujiwara no Yukinari's letter, 1020](https://emuseum.nich.go.jp/detail?content_base_id=101325&content_part_id=001&content_pict_id=001&langId=en), Tokyo National Museum | Brush pressure and deliberate gaps in the writing. |
| [Kim Su-yeon's royal certificate, 1434](https://archives.go.kr/next/newmanager/archivesRestoreSupport04.do?detail_no=1), National Archives of Korea | Loose fibers, broad gaps around the writing, and a square red impression on the worn paper. |

- **Material and headlines.** One writing field keeps the fibers visible around the ink. The paired headlines start at slightly different heights.
- **Type.** [Yuji Mai](https://github.com/Kinutafontfactory/Yuji) gives the English masthead its brush shapes, [New Tegomin](https://github.com/nagamaki008/NewTegomin) sets the section names, and Kaisei Tokumin carries the reports.
- **Seals.** Each topic seal holds one shared traditional character, such as 商 for trade or 內 for domestic news. These are original category marks with a slight break in the color where a stamp would meet the fibers, as in [Takeda Shingen's 1546 letter](https://dl.ndl.go.jp/view/prepareDownload?contentNo=1&itemId=info%3Andljp%2Fpid%2F11481262).

## Winter Count Hide

An irregular tanned hide with painted figures that gather in loose groups around the writing. These three objects are held by the National Museum of the American Indian. The [Smithsonian's image terms](https://www.si.edu/termsofuse) apply to the photographs.

| Source | What to look at |
| --- | --- |
| [Lone Dog's winter count](https://americanindian.si.edu/collections-search/object/NMAI_11377), Yanktonai Dakota | Spaced painted marks wind inward on one irregular buffalo hide. |
| [Winter count attributed to Long Soldier](https://americanindian.si.edu/collections-search/object/NMAI_125731), Hunkpapa Lakota | Rows of distinct small marks follow one another on a long cloth. |
| [Lakota winter count on cotton canvas](https://americanindian.si.edu/collections-search/object/NMAI_131477) | The marks shift in scale and color. Wear affects the whole surface, with a quieter center. |

- **Material.** Stains run along the hide's flanks and scuffs around the rim. The upper shoulder shows above the first line of writing.
- **Figures.** Original painted figures vary in size and direction. They carry no assigned historical meanings.
- **Type.** Alegreya gives the headlines a handworked weight; Vollkorn carries the reports.

## Stamped Bark Cloth

A printed Tongan ngatu sheet with a rubbed shoulder and a worn hem. These Tongan ngatu references are from the Museum of New Zealand Te Papa Tongarewa, which marks the images as all rights reserved.

| Source | What to look at |
| --- | --- |
| [Mafi and ’Anau Latu's *Ngatu fuatanga*](https://collections.tepapa.govt.nz/object/329697), 1983 | Joined lengths of beaten *hiapo* bark, a rubbed pattern over a *kupesi* tablet, and overpainted plants. |
| [*Ngatu*, maker unknown](https://collections.tepapa.govt.nz/object/83325), possibly 1932 | Panel boundaries, changes in print pressure, and different marks in adjacent sections. |
| [*Ngatu ‘uli*](https://collections.tepapa.govt.nz/object/529405), 1990 | Soot-dark overpainting stops at a pale outer register. |

- **Material.** The fibers and stains of one piece of ngatu continue past the writing and through the uneven print. Changes in dye pressure and abrasion show how the marks meet the cloth.
- **Shoulder and hem.** A dark rubbed shoulder holds the Alegreya masthead, and a lighter, worn hem closes the sheet.
- **Type.** Vollkorn carries the reports between ruled pairs.

## Serpent Runestone

A painted runestone where one serpent band frames the writing.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [Original large Jelling stone](https://commons.wikimedia.org/wiki/File:Jelling,_viking_stone,_July_2015.jpg) | Szilas, CC0 1.0. | Weathering, irregular stone shoulders, and carved bands that change direction with the face. |
| [Painted Jelling reconstruction](https://commons.wikimedia.org/wiki/File:The_Jelling_Stone_-_VIKING_exhibition_at_the_National_Museum_of_Denmark_-_Photo_The_National_Museum_of_Denmark_(9084035770).jpg), 2013 | National Museum of Denmark, CC BY-SA 2.0. | Strong blue, red, and ochre follow carved bands and fill broad areas. |
| [U 11 at Hovgården, close view](https://commons.wikimedia.org/wiki/File:U_11,_Adels%C3%B6_(imposing).jpg) | Berig, CC BY 2.5. | The surrounding serpent band loops across a weathered face. Modern red paint makes its course visible. |

- **Color.** The painted reconstruction supplies the blue field, red serpent band, and ochre knots.
- **Ornament.** One SVG bends the serpent over the shoulder, around the writing, and into the knot above the bare foot. The artwork is original and avoids copying runic passages.
- **Type.** Almendra SC gives the title and headlines sharply cut Latin forms; Literata carries the reports.

## Imperial Purple Codex

A purple codex leaf with silver text, gold initials, and draped figures at the foot.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Rossano Gospels, folio 8v](https://commons.wikimedia.org/wiki/File:RossanoGospelsFolio8vChristBeforePilate.jpg) | Rossano Gospels, sixth century; public domain. | Muted rose-purple parchment, compact writing bands, and groups of draped figures. |
| [Sinope Gospels, folio 10v](https://commons.wikimedia.org/wiki/File:Sinopensis_f10v_detail.jpg) | Bibliothèque nationale de France; public domain. | Abraded dye, thin garment highlights, and small groups of figures sharing one ground. |
| [Vienna Genesis, Deluge](https://commons.wikimedia.org/wiki/File:ViennaGenesisPict3Deluge.jpg) | Austrian National Library; public domain. | A clear division between the writing and the miniature, with aged silver lettering and quiet margins. |

- **Material.** A single mauve parchment leaf keeps its binding fold and wear outside the columns.
- **Type.** Uncial Antiqua gives the short headings rounded Latin forms, with gold initials above the silver Gentium Book Plus text.
- **Ornament.** Original draped figures share a painted ground at the foot, below the writing. Two groups remain visible on a narrow page.

## Illuminated Town Book

A civic register page organized by colored initials, red rubrics, and tightly ruled entries.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Toulouse Capitouls register, 1375–1400](https://ica.themorgan.org/manuscript/128485) | The Morgan Library & Museum, MS M.717, fol. 1r. | Red and blue paragraph marks in tightly ruled entries, with illumination concentrated in the margin. |
| [Customary laws of Paternò, 1405](https://images.museumwnf.org/full/sharing_history/sh_partners/it_01_b/3.jpg) | Archivio di Stato di Catania, via Museum With No Frontiers. Reuse terms are not stated on the image. | A large colored initial introduces the text; smaller initials and red lettering separate the entries. |
| [Endres Tucher’s town building office book, 1464–1475](https://www.uni-bamberg.de/presse/pm/artikel/ausstellung-im-germanischen-nationalmuseum/) | Germanisches Nationalmuseum, on loan from the Paul Wolfgang Merkel Family Foundation. | A large blue and red initial, broad writing margins, and red rubrics in a working administrative manuscript. |

- **Type.** Blackletter sets the short title and Cardo the running text.
- **Initials and rubrics.** A framed opening initial, then simpler blue and red capitals and paragraph marks for later entries.
- **Ornament.** A painted gilt vine on the left and a lighter red pen trail on the right carry the illumination down the sheet. Both stay visible on phones.
- **Material.** The margins carry the stronger wear; the parchment stays quieter under the text.
- **Marks and evidence.** A small balance device identifies the register; ruled accounts align the figures on analysis pages.

## Embroidered Frieze

A stitched frieze where stories sit on one linen field between stitched animal borders. The [Bayeux panorama](https://commons.wikimedia.org/wiki/File:Tapisserie_de_Bayeux_31109.jpg) shows the proportions, the [stitch detail](https://commons.wikimedia.org/wiki/File:Tapestry_by_unknown_weaver_-_The_Bayeux_Tapestry_(detail)_-_WGA24163.jpg) shows how thread fills a shape, and the [coronation panel](https://commons.wikimedia.org/wiki/File:Bayeux_Tapestry_scene29-30-31_Harold_coronation.jpg) shows how captions share the field with the sewn borders.

- **Ornament.** The procession is drawn in ochre, faded red, and dark wool so the stitches follow the figures. Colored stitches also carry the analysis bars.
- **Type.** Almendra SC sets the masthead, headlines, and short labels, echoing the open forms of the embroidered Latin captions. Gentium Book Plus sets the reports.

## Caravan Manuscript

A West African manuscript page with losses along its edges and notes in the wide margin. The references are Mamma Haidara Library folios in the Library of Congress collection, for [writing and edge wear](https://www.loc.gov/resource/gdcwdl.wdl_00030/?sp=5), [marginal glosses](https://www.loc.gov/exhibits/mali/mali-exhibit.html), and [annotated diagrams](https://www.loc.gov/exhibits/mali/mali-exhibit.html#obj1).

- **Material.** Losses vary in depth around one continuous sheet, with darker wear around the larger tears.
- **Type.** [Charm](https://github.com/google/fonts/tree/main/ofl/charm) for the title and margin notes, [Fondamento](https://github.com/google/fonts/tree/main/ofl/fondamento) for headlines, and Vollkorn for the reports.
- **Margin.** Section tabs and the issue turn sit in the wide margin, and a red pen stroke sets off the breaking lead. In analysis, the margin holds the evidence table and plots the observations as separate dots, with an open ring for a missing value.
- **Narrow width.** The register and evidence move into the reading column on narrow screens.

## Courier Slips

Each report rides its own paper slip under a central guard, with staggered edges that show the join. The Royal Asiatic Society's [Mughal Akhbarat volume](https://royalasiaticcollections.org/aurangzib_3-4_8-15_17_20-22/), PDF pages 7, 8, and 10, shows the joins and how sloped Shikastah hands and uneven strokes group the reports.

- **Layout.** Each report is mounted on a thin paper slip with its own cut edge. Its docket prints the observation turn, or "Undated" when none was recorded. The left slips tuck under the central guard, while the right slips overlap it.
- **Material.** Different paper tones, curved edges, and staggered ends make the join visible. The seam stays outside the writing and drops out when the reports stack; the lead gets a wide slip.
- **Type.** Estonia for the rising masthead, Charm for headings and dockets, and Literata for the reports.
- **Rules.** Penned divisions vary in length, pressure, and ends. Some slip edges do the work on their own, and later archive stamps are left out.

## Woodcut Tidings

A hand-colored German broadside where a vine frame and carved sun and moon carry the masthead. The three German-language broadsides are from the Wickiana collection at Zentralbibliothek Zürich, with a Public Domain Mark.

| Source | What to look at |
| --- | --- |
| [Hans Glaser’s Nuremberg news sheet, 1561](https://www.e-manuscripta.ch/zuzneb/content/titleinfo/2723858) | A large hand-colored woodcut, worn sheet edges, and closely set text. |
| [Jakob Kündig’s *Nüwe Zyttung*, 1550](https://www.e-manuscripta.ch/zuzneb/content/titleinfo/2725665) | A blackletter title over a strong cut, with an enlarged opening initial and a visible fold across the sheet. |
| [Hans Moser’s *Ein wunderbarliche Geschicht*, 1573](https://www.e-manuscripta.ch/zuzneb/wick/content/titleinfo/2724313) | A headline and cut organize a sheet of narrow, dense text columns. |

- **Masthead.** The block print carries into the vine frame and masthead, so the sheet still reads without a story illustration. A hand-colored sun and a crescent moon flank the blackletter title; their carved faces and hatching echo the 1550 and 1561 prints.
- **Type and initial.** Cardo sets the prose. A carved ground sits behind the opening initial.
- **Material.** Subdued chain lines and fibers show on the laid rag paper.
- **Issue label.** The German issue label belongs on the issue rule with the tabs and date.

## Quayside Ledger

A cream shipping ledger where compact type, fine rules, and aligned returns carry port news. The historical prints are in the public domain; the scans are from the named archives.

| Source | Credit | What to look at |
| --- | --- | --- |
| [*The Universal Asylum, and Columbian Magazine*, September 1791](https://tile.loc.gov/storage-services/service/sgp/sgpbatches/batch_dlc_himalayan_ver02/data/sn83030483/print/1791092101/0003.pdf) | Library of Congress. | The Marine List names the port before listing its arrivals. |
| [*Shipping and Commercial List*, January 26, 1816](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18160126.pdf#page=1) | FRASER, Federal Reserve Bank of St. Louis. | A compact masthead and issue line over narrative notices and dense arrival and clearance lists. |
| [*Shipping and Commercial List*, August 17, 1819](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18190817.pdf#page=1) | FRASER, Federal Reserve Bank of St. Louis. | The almanac and Marine List sit below the issue line. The [second page](https://fraser.stlouisfed.org/files/docs/publications/scl/scl_18190817.pdf#page=2) shows how quotation tables align their figures. |

- **Masthead.** A small ship cut sits inside the Bodoni masthead.
- **Type and rules.** Caslon sets the prose. Following the 1791 page, a fine upright rule runs through the center, short centered cutoffs separate reports, and double rules separate sections.
- **Notices.** Story topics are set in capitals, and the dateline prints the observation turn. When there is none, it prints a labeled issue turn instead.
- **Evidence.** Figures align in the returns, and missing observations stay explicit.

## Coffeehouse Half-Sheet

A half-sheet essay paper in Fell types, with a drop initial and catchword. These public-domain issue scans are from the Internet Archive periodicals collection.

| Source | What to look at |
| --- | --- |
| [*The Daily Courant*, March 11, 1702](https://archive.org/details/sim_daily-courant_1702-03-11_1) | Large title over a ruled date and a pronounced opening initial. |
| [*The Spectator*, March 19, 1711](https://archive.org/details/sim_spectator-1711_1711-03-19_1-8_16) | Roman issue number in the corner, a prominent title, and dense setting for an essay. |
| [*The Spectator*, April 12, 1711](https://archive.org/details/sim_spectator-1711_1711-04-12_1-8_37) | The rules and italic date line make a clear break between the title and the first paragraph. |

- **Type.** [IM Fell English](https://github.com/google/fonts/tree/main/ofl/imfellenglish) sets the mixed-case masthead, running text, and italic date.
- **Masthead.** The issue number sits in the corner, and the date gets a clear spot between the two masthead rules.
- **Setting.** The copy is flush left so word spacing stays even. A drop initial opens the first report, and the catchword at the foot opens the next section. A light fold and laid paper carry the half-sheet character.

## Stargazer’s Almanack

A stitched American almanac where the calendar grid leads into four reports. Benjamin Banneker’s [*Almanack and Ephemeris for 1793*](https://nmaahc.si.edu/object/nmaahc_2014.63.31) was printed by Joseph Crukshank on folded and stitched paper. The Smithsonian National Museum of African American History and Culture lists no known copyright restrictions on accession 2014.63.31.

| Source | What to look at |
| --- | --- |
| [Calendar and ephemeris leaf](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_005) | A spaced month heading above close date columns and a narrow table of planetary positions. |
| [Peace-Office essay](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_008) | A plain prose setting with a small capital opening and a strong heading rule. |
| [Virginia court notices](https://transcription.si.edu/pdf/8045/NMAAHC-2014_63_31_012) | Close serif type with outer paper edges still visible. |

- **Masthead.** The title and cutoff sit together like the month heading.
- **Type.** [Libre Baskerville](https://github.com/google/fonts/tree/main/ofl/librebaskerville) for the sturdy book type and lining figures, and IM Fell English for the smaller labels.
- **Layout.** Short lengths of rule and a slim gutter labeled **Turn** carry the calendar grid into the four reports. A stitch and a narrow printed border identify the booklet from the edges.
- **Evidence.** Tables are reserved for data the game actually observed.

## Steam-Press Broadsheet

A Victorian illustrated weekly whose engraved waterfront and blackletter title form one masthead. These Library of Congress Prints and Photographs Division scans are the references. They have no known restrictions on publication.

| Source | What to look at |
| --- | --- |
| [*The Illustrated London News*, first issue, 14 May 1842](https://www.loc.gov/pictures/item/95514551/) | An engraved skyline integrated with the title, one issue line, and modest report headings over tightly ruled columns. |
| [*Frank Leslie's Illustrated Newspaper*, 19 November 1859](https://www.loc.gov/item/2007683549/) | A main engraving with type set close around it. The portrait follows Martin M. Lawrence's photograph. |
| [*How Illustrated Newspapers Are Made*, 2 August 1856](https://www.loc.gov/pictures/item/98510934/) | Hatched shadows and small cuts inserted within columns. |

- **Masthead.** The original waterfront engraving and blackletter title read as one masthead at game width. On a phone, the title sits just above the full engraving. The masthead is permanent, so the paper keeps its character when the issue has no story engravings.
- **Layout.** One ruled line holds the issue details and section tabs when they fit, over Bodoni headlines and closely set Caslon copy. In a wide ordinary issue, a broad lead shares the first row with a brief; later briefs pair evenly. Breaking and analysis leads take the full row. Rules divide the reports without category icons.
- **Story art.** An optional engraving sits close to the story with a thin double rule around it.

## Brocade Picture News

A Meiji color woodblock news sheet, framed in vermilion with a folded title ribbon, drawing on Utagawa Yoshiiku's color woodblock supplements to *Tokyo Nichi Nichi Shinbun*. The references come from the Lavenberg Collection of Japanese Prints at the University of Oregon, and the template uses original drawings; reuse terms for the scans are unconfirmed.

| Source | What to look at |
| --- | --- |
| [*Showing the Flag*, no. 849, 1874](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/showing-the-flag.html) | A cream title ribbon held by two figures, a smaller folded panel for the issue number, and a strong red border. |
| [*Man Ousts His Wife and Her Lover*, no. 940, 1875](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/man-ousts-his-wife-and-her-lover.html) | Roof lines and changes of color make room for the writing among the figures on a single printed surface. |
| [*Granddaughter-In-Law*, no. 838, 1874](https://pages.uoregon.edu/jsmacollections/home/artists/utagawa-yoshiiku-1833-1904/grand-daughter-in-law.html) | Bold patterns and outlines distinguish overlapping shapes, with fine lettering in the open field. |

- **Masthead.** The folded title ribbon and small winged bearers appear on every issue. The bearers follow the bent poses and fine feather lines of the prints. A hanging slip below the ribbon is the design's edition imprint, separate from the ribbon and bearers. It prints the edition number, which game issues record for this design, above the cutoff; without a number it shows the cutoff alone.
- **Story art.** When a story has its own illustration, it shares the printed surface with the copy.
- **Frame.** The vermilion frame uses overlapping strokes with uneven edges and grain running along each pass.
- **Layout.** Breaking news gets a broad, centered lead above the unequal pairs of briefs. Tapered rules separate the briefs.
- **Controls.** The tab ink stays inside a complete keyline, with indigo selection in the browser.
- **Lettering.** The ribbon tail reads 錦繪新聞 (illustrated brocade news) from right to left. The publisher's slip at the foot reads 版元. These marks use a six-character subset of [Noto Serif JP](https://github.com/notofonts/noto-cjk/tree/main/Serif), bundled under the SIL Open Font License in [noto-serif-jp-OFL.txt](../../../../../vox-agents/newspaper/public/assets/licenses/noto-serif-jp-OFL.txt).

## Hawker’s Handbill

A pink street sheet with a tall slanted masthead, broken rules, and a hawker's cry in the gutter. The template draws on Mexican street sheets printed by Antonio Vanegas Arroyo and illustrated by José Guadalupe Posada. These three scans from The Met are marked public domain.

| Source | What to look at |
| --- | --- |
| [*Gaceta Callejera*, no. 7, 1893](https://www.metmuseum.org/art/collection/search/729891) | A tall, condensed, slanted masthead, a small date and issue line, and thick rules interrupted by gaps in the ink. |
| [*Dialogue between Concepcion and Mateana*, 1903](https://www.metmuseum.org/art/collection/search/717914) | Several widths of display type above dense dialogue, with short Spanish lines set in the gutter and along the sides. |
| [*Gran cometa y quemazón* and *La Paloma Azul*, ca. 1899](https://www.metmuseum.org/art/collection/search/717634) | Contrasting frames divide one sheet into two subjects. The pink comes from the paper stock and the lettering stays dark. |

- **Masthead.** A tall, condensed, slanted masthead sits on pink stock with broken black rules.
- **Ornament.** A heavy open bracket and a vine border frame the first pair of notices. Plainer rules and different headline styles distinguish the later notices. The type and rules carry the sheet when there is no story illustration.
- **Language.** News and navigation stay in English. Two Spanish lines are deliberate: *Hoja volante de la plaza* shares the issue line with the turn and edition number, and *Avisos* marks the start of the notices.
- **Gutter.** The hawker's cry, *¡A centavo la hoja!*, runs in the wide gutter and returns beside the printer's imprint at the foot.

## Evening Extra

An evening extra whose blackletter nameplate sits under the front page's own headlines and edition stamps. Evening Extra draws on three front pages of *The Evening World* from the Library of Congress's Chronicling America collection. The New York Public Library supplied these public domain issues. The monochrome scans show the type and ruling; they do not establish the color of the ink or paper.

| Source | What to look at |
| --- | --- |
| [25 March 1911, Final Edition](https://www.loc.gov/item/sn83030193/1911-03-25/ed-1/) | A Roman headline and an italic headline above the newspaper name, between thin rules. Oval edition stamps flank the name. |
| [16 June 1891, Extra](https://tile.loc.gov/image-services/iiif/service:ndnp:nn:batch_nn_isahakyan_ver01:data:sn83030193:00206539586:1891061603:0237/full/pct:12.5/0/default.jpg) | The two EXTRA labels put the edition on either side of the name. The price line separates the masthead from tightly packed reports. |
| [20 April 1912, Latest Extra](https://www.loc.gov/item/sn83030193/1912-04-20/ed-1/) | Rectangular edition stamps and large display type make the breaking news clear. Narrow sans serif heads alternate with wider Roman heads below. |

- **Front rule.** The ordinary front reprints two of its headlines above the blackletter nameplate; the full stories stay below. The breaking front moves its lead headline and deck there instead.
- **Edition and price.** Oval edition marks become boxed EXTRA stamps, and the one-cent price line carries the reader's tabs.
- **Layout.** Briefs pair with narrow rules and vary their headline faces. The breaking story's prose, links, and votes share one centered measure, with room beside the story when it has art. The body is flush left to keep word spacing even.
- **Material.** The newsprint has a slightly uneven edge, fine fibers, and wear near the margins, with the tone behind the text kept quiet enough for dark ink.

## Tendril Monthly

A Vienna Secession monthly in plum ink and warm cream, built from angular lettering and botanical blocks. The Vienna Secession's *Ver Sacrum* changed its cover from issue to issue. Use these scans as references for original artwork.

| Source | Credit | What to look at |
| --- | --- | --- |
| [January 1898 cover](https://artsandculture.google.com/asset/titelblatt-ver-sacrum-organ-der-vereinigung-bildenden-k%C3%BCnstler-%C3%96sterreichs-1898-jg-1-heft-1/NgGTFjIUaduJQQ) | Alfred Roller, Secession, Wien | Angular letterforms and an olive tree panel divide the ochre cover into blocks. The roots break out of the planter. |
| [September 1898 cover](https://onlinecollection.leopoldmuseum.org/objekt/7726-ver-sacrum-zeitschrift-der-vereinigung-bildender-kunstler-osterreichs-grunderausgabe-september-1898-1-jg-h-9/) | Leopold Museum, Vienna, inv. 5979 | Pale lettering and an image share a green field. The ruled edge and paper wear are visible even at a glance. |
| [*Duchess and Footboy*, 1901](https://artsandculture.google.com/asset/book-illustration-%E2%80%9Educhess-and-footboy%E2%80%9C-by-koloman-moser-in-ver-sacrum-1901-vol-4-no-21-p-356/hAGphvgR1ODMzg?hl=en) | Koloman Moser, Secession, Wien | Stems, diamonds, and a warm spot color form a frame around a strong black and white illustration. |

- **Masthead and ink.** The angular masthead lettering sits above the tabs. It and the serif copy are printed in plum ink on warm cream stock.
- **Lead art.** The botanical block print gets room at the top of the ordinary lead headline.
- **Rules.** Double rules above and below the tabs and across the evidence give the sheet its structure. The gutter and story rules stay lighter so they guide the eye to the copy.

## Telegram Form

A cablegram form where engraved routes, service boxes, and typed marks carry the dispatch. Use period cablegrams as references for original artwork. Each shows a different part of the form's design.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Anglo-American cablegram, 8 April 1897](https://storage.googleapis.com/mnhs-finding-aids-public/library/findaids/00698/pdf/5355.pdf) | James J. Hill Papers, Minnesota Historical Society | A blackletter company name and Atlantic route engraving sit above the routing fields. An oval purple stamp crosses a rule. |
| [Western Union telegram, 19 January 1917](https://www.archives.gov/files/historical-docs/doc-content/images/zimmermann-telegram.pdf) | U.S. National Archives | Service and filing boxes flank the large company name. Double rules separate the preprinted form from the typewritten message. |
| [Canadian Pacific railway telegram, 14 August 1933](https://hub.catalogit.app/northern-ontario-railroad-museum-and-heritage-centre/folder/entry/canadian-pacific-railway-telegram-from-t.-a.-wilson-esquire-to-s.-b.-mcconnell) | Northern Ontario Railroad Museum and Heritage Centre, item 2022.321.01 | Folded stock, hand marks, and uneven typewriter ink give the dispatch its material character. |

- **Masthead.** The nameplate is centered above engraved cable routes between two coastal stations. The section tabs sit in a service box with the issue details opposite. The browser marks the selected service with a typed X.
- **Dispatch fields.** Each dispatch is filed with its observation turn, or "Undated" when none was recorded, its message number, and its word count. Links and rules use the form's blue border ink.
- **Stamps.** A violet receiving stamp crosses the masthead rule on ordinary editions. Red is reserved for the breaking priority stamp and service field.
- **Material.** The pale paper has a matte, frosted finish with soft clouding and fine grain, without strong folds, directional streaks, or show-through behind the news.

## Sunday Funnies

An early Sunday comic where panel rhythm, flat inks, and numbered corners guide the page. The references guide original page ornaments.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Little Nemo in Slumberland*, 14 February 1909](https://bmj2k.files.wordpress.com/2012/02/little-nemo-19090214-l.jpg?h=1024&w=790) | Winsor McCay, public domain strip, color scan via *The Saturday Comics*. The [Library of Congress](https://blogs.loc.gov/headlinesandheroes/2018/06/before-bang-pow-zap/) identifies the strip in that day's *Omaha Daily Bee*. | The lettered title is printed in two blocks across the first row. Numbered corners, tight gutters, and panels of several widths and heights guide the eye through the page. |
| [*The Washington Times*, 12 January 1919](https://comicbookexperience.com/exhibition/artifact/cs-ca-krazy-kat-1919-01-12-p174) | George Herriman and other artists, public domain scan via ComicBook Experience. | A narrow vertical strip runs beside the wide rows. Each strip has its own heading above boxed panels with irregular lettering and a strong black outline. The scan is monochrome. |
| [*Banana Oil* and *Count Screwloose of Tooloose*, 10 November 1929](https://1.bp.blogspot.com/-5R3_WgH8fkI/UIXvP7NyHWI/AAAAAAAAI1Q/Cg5OX3VFS0A/s1600/Screwball%2BSunday%2B3%2Bpage%2B1%2BMilt%2BGross%2B1929%2Bcount%2Bscrewloose.jpg) | Milt Gross, original public domain strips from the Paul Tumey collection in a 2012 presentation. | The original panels use a small palette of flat inks, warm paper inside the balloons, and expressive black contours. |

- **Masthead.** The stock title, *The Sunday Colour*, splits into vermilion and blue panels, with the section tabs between them on wide sheets and beneath them on narrow ones. Other titles set live lettering on a single vermilion and blue block instead of the split nameplate.
- **Layout.** Every panel has a numbered corner; a topic caption joins the number only when a story tag matches a news category. Briefs pair in alternating wide and narrow panels inside narrow gutters and slightly uneven black frames. Breaking and analysis leads get their own row.
- **Material.** The halftone dots stay in the colored bands, and the news sits on quiet warm paper.
- **Recurring art.** The comic art lives in the parts of the page that always print. The wide margin tells a three-panel story about a rising sun, the footer closes with a sleeping moon, and the earlier-report link takes the shape of a speech balloon.

## Pictogram Bulletin

An Isotype bulletin where flat cuts, numbered labels, and open statistical plates from the Vienna workshop guide original artwork.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Streiks und Aussperrungen*, plate 88 of *Gesellschaft und Wirtschaft*, 1930](https://www.davidrumsey.com/luna/servlet/detail/RUMSEY~8~1~325234~90094188) | Otto Neurath and Vienna's Social and Economic Museum, scan from the David Rumsey Map Collection, David Rumsey Map Center, Stanford University Libraries, under the [collection's terms](https://www.davidrumsey.com/about/copyright-and-permissions). The [Wienbibliothek im Rathaus copy](https://www.digital.wienbibliothek.at/wbrobv/content/pageview/2296036) is marked public domain. | A muted factory silhouette sets the context. Red fists of one size show the amounts, including partial units. The legend, years, and plate number make the sheet readable. |
| [Isotype leaflet, c. 1935](https://isotype.univie.ac.at/en/category/documents/) | Otto and Marie Neurath Isotype Collection, University of Reading, via the University of Vienna. Gerd Arntz designed the emblem. No reuse terms stated on the item page. | A black and red emblem and compact sans serif lettering establish the identity on pale stock. |
| [*Picture Dictionary*: voters, 1930–1933](https://www.wienmuseum.at/items/uploads/images/1762264128_1OpQwyeUzj4S.jpg) | Gerd Arntz and colleagues, Otto and Marie Neurath Isotype Collection, University of Reading, via the [Wien Museum](https://www.wienmuseum.at/folder_wissen_fuer_alle_Isotype_die_Bildsprache_aus_Wien). No reuse terms stated on the exhibit page. | Flat shapes, cutout details, and small specimen numbers give each figure a distinct silhouette. |

- **Masthead.** The geometric nameplate and workshop emblem pair with a pale skyline on the wide sheet.
- **Layout.** Numbered section tabs and report labels organize the briefs with open space and a single section rule. Links use the dark text ink.
- **Statistical plate.** The plate comes before the account. Every red crate is the same size and represents 10 percentage points; any remainder shows as a partially filled last crate (30 percent is three full crates). The exact values and a key are printed with it.
- **Missing values.** A missing observation keeps its label and has no crates. Other kinds of evidence use a plain table.

## Glossy Photo Weekly

A photo weekly where a compact red nameplate and large photographs set the page. Study the cover and two interior arrangements from the [first issue of *LIFE*, 23 November 1936](https://www.life.com/history/lifes-first-ever-cover-story-building-the-fort-peck-dam-1936/). The scans and Margaret Bourke-White's photographs are from the LIFE Picture Collection; use them for reference. The sample harbor photograph by [Paul Vanderbilt](https://www.loc.gov/item/2017868572/) is public domain and is bundled with the reader.

| Source | What to look at |
| --- | --- |
| [Fort Peck Dam cover](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-34-756x1024.jpg) | A compact red nameplate and date strip frame a high contrast photograph. The image keeps its strong vertical proportions. |
| [Opening feature, page 9](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-35.jpg) | Volume and date flank the condensed name. A large photograph is followed by a narrow, heavy headline and a clear serif text block. |
| [Fort Peck spread, pages 14–15](https://i0.wp.com/static.life.com/wp-content/uploads/migrated/2012/11/150330-fort-peck-dam-38-1024x683.jpg) | One bold photograph anchors smaller pictures, captions, and short blocks of text. Most of the divisions come from the geometry of the images and the gutters. |

- **Masthead.** A compact vermilion nameplate sits on warm coated stock.
- **Type.** The narrow capitals of [League Gothic](https://www.theleagueofmoveabletype.com/league-gothic), an Alternate Gothic revival, set headlines, the issue line, and folios. The broad proportions and firm serifs of [TeX Gyre Schola](https://ctan.org/pkg/tex-gyre-schola), a Century Schoolbook revival, set running copy and captions. These are visual matches to the roles on page 9. The earlier report is a quiet italic, and links use text ink.
- **Story art.** On the widest sheet, a monochrome photograph can sit between paired briefs; on a narrow sheet it opens the story above the copy. The caption stays with the picture.
- **No art.** Without art, the briefs take the full width of the grid and the first row gets stronger headlines.

## Asymmetric Grid

A Swiss journal page where size, alignment, and a narrow gutter organize a page of type. [*Neue Grafik*](https://www.lars-mueller-publishers.com/neue-grafiknew-graphic-designgraphisme-actuel-1958-1965) is the model for the page's organization. The issues were edited by Richard Paul Lohse, Josef Müller-Brockmann, Hans Neuburg, and Carlo Vivarelli. The source images are for reference; the linked pages state no license to reproduce them.

| Source | Credit | What to look at |
| --- | --- | --- |
| [No. 1 cover, September 1958](https://www.theprintarkive.co.uk/cdn/shop/products/1092-Neue-Grafik-1958-LMNV-1_1200x1200.jpg?v=1663775971) | *Neue Grafik*, photographed by The Print Arkive. | A bold mixed case name lines up with an oversized issue number and small contents blocks. The cover itself is black on pale stock. |
| [No. 1 introduction](https://www.neugraphic.com/1/01a.jpg) | Original issue scanned by [Neugraphic](https://www.neugraphic.com/neue_grafik1.html). | Compact upright type, small headings and folios, and a narrow gutter carry the page without art or repeated rules. |
| [Concert posters, No. 4, December 1959, pp. 22–23](https://storage.ghost.io/c/f9/9b/f99be44b-1513-48cb-a1ee-84aa342901cb/content/images/S3/grafik/328/03_NeueGrafik_04_Seite_22-23.jpg) | Josef Müller-Brockmann's work, shown in the Lars Müller Publishers facsimile via [*Grafik*](https://www.grafik.net/making-history/). | Images and small captions start on different rows of the same grid. The content supplies the strong shapes and occasional color. |

- **Type.** [TeX Gyre Heros](https://ctan.org/pkg/tex-gyre-heros) sets the bold mixed case name and the regular flush left copy. Its Helvetica roots make it a close visual stand-in for the journal's grotesque. Weight and size carry the hierarchy, with normal spacing in the copy.
- **Header and links.** The header holds only the nameplate and section tabs. Links use dark ink, and spacing and small labels set off the stories.
- **Front stacks.** The ordinary front splits its numbered reports into two stacks that read down the left before the right. Above 760 px they sit side by side; narrower sheets put the left stack first.
- **Contents.** From 940 px a narrow contents column labeled *Inhalt* sits beside the front's reports under an oversized numeral. The numeral normally shows the cutoff turn, because the stock design has no edition imprint and game issues record no edition number for it; when a renderer supplies an edition number, the numeral prints that instead. Narrower sheets leave the contents out.

## Darkroom Contact Sheet

A photographer's contact sheet where pale exposures on a dark field mark the sections. The photographer's working proof, with edge marks and an occasional marked selection, guides the design; the scans are reference only.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*London 12*, 1952–53](https://www.nga.gov/artworks/86987-london-12) | Robert Frank Collection, gift to the National Gallery of Art. © Robert Frank Foundation. | The horizontal strips carry tiny edge numbers. Wax pencil rectangles mark a few choices and leave most frames untouched. |
| [*People in the City, and Signs*, Oakland, 1952](https://museumca.org/wp-content/smush-webp/2020/07/People-in-the-City-and-Signs-contact-sheet.jpg.webp) | Dorothea Lange, gift of Paul S. Taylor, © The Dorothea Lange Collection, [Oakland Museum of California](https://museumca.org/blog/how-omca-making-dorothea-langes-archive-available-all/). | Nearly square silver prints and small vertical edge lettering mark the strips. The black gaps are narrow and slightly uneven. |
| [*Benefit, The Museum of Modern Art, New York City*, 1977](https://web-drupal-cms-prod.clevelandart.org/sites/default/files/Jan-Feb_2020_Fink_A.jpg) | © Larry Fink, gelatin silver print shown by the [Cleveland Museum of Art](https://www.clevelandart.org/articles/proof-photography-era-contact-sheet). | Grease pencil corners show a proposed crop. Small file marks and a handwritten assignment label sit outside the frames. |

- **Frame marks.** The film edges carry section tabs and frame numbers. A single red grease pencil outline marks the first print on each page. In the browser, a short white pencil stroke marks the selected tab.
- **Material and type.** The thin gutters and narrow paper edge carry the design even without photographs. The pale prints vary slightly in exposure. Heros sets the headlines and film lettering, Schola the body, and links stay in text ink.
- **Layout.** A breaking story gets the full strip. Any print alone on its strip, the lead or a lone brief, fills the strip with its copy, footer and art as well as its frame, headline and deck. On wide paper a breaking lead with a photo sets the copy and photo side by side within its print. Paired briefs fill their half of the strip. The analysis table sits on a smaller print with two crop corners beside the lead, or below it on narrow paper.

## Cut-and-Paste Zine

A hand-pasted punk zine of torn blocks, cut type, and copier shadow. The handmade pages in [Cornell University Library's fanzine exhibition](https://exhibits.library.cornell.edu/punkfest/feature/rise-of-the-fanzines) are the starting point, and these images are reference only. Covers show how the pieces meet; dense interiors show what keeps the copy readable.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*Sniffin’ Glue*, no. 3, September 1976](https://taylakruger.wordpress.com/wp-content/uploads/2020/10/sg.jpg) | Mark Perry. Photograph credited to Burnside Rare Books by [Tayla Cyan](https://taylakruger.wordpress.com/2019/09/29/sniffin-glue-the-definitive-punk-zine/). No reuse license stated. | Loose marker lettering and a small typewritten line above a high contrast image. A lopsided frame and a staple give the cover its physical shape. |
| [*Anarchy in the UK*, no. 1, December 1976](https://www.sothebys.com/en/buy/auction/2022/the-sex-pistols-the-stolper-wilson-collection/jamie-reid-and-sophie-richmond-anarchy-in-the-uk) | Jamie Reid with Sophie Richmond and Vivienne Westwood, published by Glitterbest. Photographed by Sotheby’s. No reuse license stated. | Torn labels bridge adjacent pieces. News clippings, marker captions, and tilted black shapes carry the collage into the gutter. |
| [*City Fun*, 6 November 1979](https://www.mdmarchive.co.uk/artefact/9433/Distractions-Fast-Cars-Slaughter-and-the-Dogs-Grass-Roots-Books-Fanzine-1979) | Grass Roots Books, contributed by Abigail to Manchester Digital Music Archive. The archive lists CC BY-NC-SA 4.0. | In a packed interior without photos, heavy cut titles and a narrow vertical strip of lettering break up straight typewritten columns. |

- **Masthead and tabs.** The stock title, *The Paste-Up*, shows hand lettered nameplate artwork; other titles are set in live type on a pasted scrap. The nameplate sits over a torn toner block that runs into the spine, with one staple and a soft copier shadow. The section tabs are cut from different kinds of type, and the browser rings the current tab in felt tip.
- **Material.** Most of the copier dropout stays in solid blacks so the copy stays clear. Whole clippings are staggered with varied widths and indents.
- **Category labels.** Each category label gets its own treatment by position, including an outlined word and a vertical strip.
- **Type.** [Courier Prime](https://quoteunquoteapps.com/courierprime/) sets the upright body, with dark underlined links. Heros and League Gothic set the pasted headlines, and the breaking headline is reversed out of toner.
- **Evidence.** The analysis table sits on a tilted newsprint backing beside the report on wide paper and below it on phones.
- **Controls.** Three pairs of hand drawn vote marks repeat in page order: circled plus and minus, arrows, and checked and crossed boxes. A selected mark is filled. The browser and game use the same artwork.

## Teletext Screen

A Ceefax page where block color, dotted leaders, and numbered pages carry the service. Captures from the Teletext Museum, used as visual references, show the type, few flat colors, and short lines of an actual text service.

| Source | Credit | What to look at |
| --- | --- | --- |
| [BBC1 page 100, 3 October 1983](https://teletext.mb21.co.uk/gallery/ceefax/evening/19831003/100.gif) | BBC Ceefax, captured by Mark Cook and [archived by the Teletext Museum](https://teletext.mb21.co.uk/gallery/ceefax/main1.shtml). | A blue band carries the yellow block name. Right aligned page numbers, dotted leaders, and short blue rules organize the compact index. |
| [King's Cross fire report, 28 November 1987](https://teletext.mb21.co.uk/gallery/ceefax/ceefax-298s03-19871128.GIF) | BBC Ceefax, [Teletext Museum's In Vision archive](https://teletext.mb21.co.uk/gallery/ceefax/in-vision.shtml). | A thin blue signal line passes behind cyan and yellow block letters. The white opening and cyan paragraphs share one left edge above the bottom page links. |
| [Freddie Mercury report, 25 November 1991](https://teletext.mb21.co.uk/gallery/ceefax/cx_merc2.gif) | BBC Ceefax, [Teletext Museum's 1991 gallery](https://teletext.mb21.co.uk/gallery/ceefax/main2.shtml). | A small cyan news mark sits beside the headline, leaving most of the frame to the story. A blue strip holds the related page numbers. |

- **Type and masthead.** [Ben Harris's Bedstead](https://bjh21.me.uk/bedstead/), based on the Mullard SAA5050 character generator, sets selectable text. The stock title, *Teletext Bulletin*, is drawn as a short mosaic nameplate; other titles use live lettering. Most type is white, cyan, or yellow on black.
- **Divisions.** Solid blue bands mark divisions and links to numbered pages.
- **Index.** The ordinary edition has an index with dotted leaders and right aligned page numbers; the same numbers mark the stories below. In the browser a row jumps to the headline; in the game it opens the article.
- **Breaking.** On the breaking edition the lead comes first, with the directory beside it or below on phones.
- **Evidence and width.** The analysis evidence is set like a teletext price table, with values aligned on the right and missing rows labeled in words. The reading rows reflow on narrow screens.

## Mission Console

A ground control console where a dark tube, recessed keys, and digit drums carry the issue. These Apollo and Shuttle ground control photographs are references.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Apollo 11 at touchdown, 20 July 1969](https://www.nasa.gov/image-detail/amf-s69-39601/) | NASA, S69-39601. | Tightly grouped switches and labels share a sloped surface. A control belongs to a bank, with blank space separating the banks. |
| [Apollo 13 Mission Control, 16 April 1970](https://www.nasa.gov/image-detail/amf-s70-35368/) | NASA, S70-35368. | A few large plots and tables serve the room. The smaller console screens carry denser readouts. |
| [Shuttle Mission Control panel](https://www.nasa.gov/wp-content/uploads/static/history/computers/p256.jpg) | NASA, S-80-26315, figure 8-2 in [*Computers in Spaceflight*](https://www.nasa.gov/wp-content/uploads/static/history/computers/Ch8-2.html). | A dark CRT displays aligned blocks of text. Recessed keys and separate annunciator banks sit on the lighter console around it. |
| [Working DEC VT100](https://commons.wikimedia.org/wiki/File:DEC_VT100_(30280228885).jpg) | Wolfgang Stief, CC0. | The recessed hood shades the rounded glass. A broad reflection and dark corners show the shape of the tube even where there is no text. |

- **Console.** The masthead and recessed section keys sit in a short rail of painted metal, with screws and pull handles on the frame.
- **Type.** Heros sets the engraved legends, and digit drums show the real issue turn. [IBM Plex Mono](https://github.com/IBM/plex) carries the screen text with a soft phosphor glow and brighter green for headings and figures.
- **Screen.** The screen is recessed in a dark hood, with edge shadows, a soft reflection, and a fine raster showing the curve of the glass.
- **Layout.** The issue stays on one tube. Ordinary briefs pair with thin rules. A breaking front lights the amber caution lamp and sets its lead in larger type above a double rule on the same glass.
- **Evidence.** The analysis table sits beside the lead's prose on wide screens and below it on phones, with values aligned on the right and missing observations labeled in words.

## Endless Scroll

A social feed where each news category posts as an account with an avatar and turn. These contemporary timelines show how a feed can mark identity, time, and actions without interrupting a post.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Bluesky Following feed](https://is1-ssl.mzstatic.com/image/thumb/PurpleSource211/v4/54/33/44/54334473-5955-3c02-0ef4-855bc2374078/ios_5.5_1opener.png/392x696bb.png) | Bluesky, [App Store listing](https://apps.apple.com/us/app/bluesky-social/id6444370199). | Circular avatars mark the start of a post. Short timestamps sit by the byline, and action icons follow the copy. |
| [Threads web update](https://about.fb.com/wp-content/uploads/2025/04/Threads-Web-Updates_Header.jpg) | Meta, [Threads newsroom announcement](https://about.fb.com/news/2025/04/new-features-threads-web-experience/). | A short tab strip sets the scope. A quiet vertical rule ties related posts together. |
| [Mastodon 4.4 mobile web](https://blog.joinmastodon.org/2025/07/mastodon-4.4/hero_hu_9095b105a5f7d04d.png) | Mastodon, [release announcement](https://blog.joinmastodon.org/2025/07/mastodon-4.4/). | Post text, optional media, and an action row share one width on a narrow screen. |

- **Accounts.** Each news category posts as a recurring account with a display name, handle, and distinct round icon. For example, Trade Winds reports on routes, Treasury Ledger covers the economy, and Congress Floor reports on the World Congress. Accounts follow the same tag priority as the headline marks, and the publication account posts when no tag matches.
- **Turn.** Every post shows a turn by the account name: the observation turn, or the issue cutoff when none was recorded. The cutoff stays out of the masthead, and engagement counts are left out.
- **Layout.** One post per row. On wide screens a thin spine connects the avatars, and optional art can sit beside the copy. On phones the account sits above full width text, with any attachments stacked below.
- **Masthead and breaking.** The masthead is short, with the title and sections sharing a row when they fit. Breaking news gets priority through type and a short accent rule.

## E-Paper Edition

An e-reader edition where a gray panel and numbered reports present a whole paper. The reference photos show how a reflective screen can carry a whole edition.

| Source | Credit | What to look at |
| --- | --- | --- |
| [NRC front page on reMarkable](https://terkuile.app/assets/remarkable-paperboy/nrc.jpg) | [reMarkable Paperboy project](https://terkuile.app/projects/remarkable-paperboy.html). | The gray of the display and the surrounding frame stay visible around the entire printed page. |
| [New York Times on Kindle Paperwhite](https://techinch.com/content/blog/387-On-the-Kindle-Paperwhite/kindle-nyt.JPG) | [Techinch](https://techinch.com/blog/On-the-Kindle-Paperwhite). | A simple section list and compact article titles give readers a way into the edition. |
| [USA Today on Plastic Logic's QUE](https://scx2.b-cdn.net/gfx/news/hires/ereaderboomk.jpg) | Associated Press, [Phys.org](https://phys.org/news/2010-01-e-reader-boom-kindles-variety-options.html). | The broad display fits several columns and lets a lead story anchor the page. |

- **Device and type.** A matte gray panel and a thin grip edge suggest the device. Schola sets the masthead and reports, and Heros the controls.
- **Report numbers.** Each report gets a number in the editor's reading order. The number repeats beside the headline in the front overview, in the browser contents rail, and in the page controls.
- **Pictures.** The front overview has no illustrations. In the browser, when an analysis lead has an evidence table, its overview entry shows the table beside the summary, or below it at 760 px and narrower; a lead without one shows only its summary. Full reports show any image assigned to the story; the sample issue uses a grayscale harbour engraving.
- **Browser and game.** In the browser, readers turn pages, change type size, and return directly to the front. The game has none of those controls: its numbered overview entries open the article detail view, and the section sheets keep the full reports.
- **Evidence.** Analysis figures stay with their report, and a missing row is hatched while keeping its text label.

## Union Press Weekly

An industrial weekly with an engraved treadle press in the masthead and lozenge borders. Three fronts from the Library of Congress [Chronicling America collection](https://www.loc.gov/collections/chronicling-america/about-this-collection/) give it its direction. The Library lists them as believed to be in the public domain or without known restrictions.

| Source | Scan contributed by | What to look at |
| --- | --- | --- |
| [*Industrial Freedom*, April 22, 1899](https://tile.loc.gov/image-services/iiif/service:ndnp:wa:batch_wa_hemlock_ver02:data:sn88085617:00211108484:1899042201:0208/full/2000,/0/default.jpg) | Washington State Library | An outlined serif nameplate and fine rules above close columns. An ornamental border picks out a heading while leaving the surrounding copy plain. |
| [*The Labor World*, February 21, 1903](https://tile.loc.gov/image-services/iiif/service:ndnp:mnhi:batch_mnhi_isuzu_ver01:data:sn78000395:00212472475:1903022101:0031/full/2000,/0/default.jpg) | Minnesota Historical Society | Heavy masthead type, condensed display heads, beaded rules, and a union label in the advertising column. Different rules give different notices their place. |
| [*The Commonwealth*, November 15, 1912](https://tile.loc.gov/image-services/iiif/service:ndnp:wa:batch_wa_cedar_ver01:data:sn84025731:00211107716:1912111501:0093/full/2000,/0/default.jpg) | University of Washington Libraries | Small boxed matter flanks the nameplate. A condensed banner and a full-width deck give way to close, ruled columns. |

- **Masthead.** An engraved treadle press fills the left masthead box. The curved spokes, open platen, and foot treadle follow the [1903–04 Old Style Chandler & Price press](https://collections.museumsvictoria.com.au/items/404303) at Museums Victoria. The drawing is original; the museum photo is CC BY 4.0. The right box holds the actual edition and cutoff, which move below the title on narrow paper.
- **Type.** Bold Schola heads sit above dark running copy, and the slightly worn type and press stay visible in text-only editions.
- **Ornament.** The linked lozenges of *The Labor World* surround the masthead boxes and selected notices. Double rules cross the issue strip and fine straight rules separate reports. Concentrating the ornament on the boxed matter preserves the hierarchy of the original.
- **Breaking and briefs.** A condensed League Gothic breaking banner sits over a wider deck. Paired briefs mix condensed and compact serif heads.
- **Evidence and art.** On analysis pages the evidence sits alongside the prose as a compact returns table with dotted rules and missing turns labeled. The harbour cut is optional.

## Pink Market Sheet

A salmon financial sheet where the nameplate ears hold the contents and the cutoff. It draws on how trade papers put prices and market commentary on the same page. The [*Financial Times* history by Anita Hague and Richard Asquith](https://www.asiarchive.com/wp-content/uploads/2013/03/587.pdf#page=3) dates the change from white to pink paper to 1893. The stock is pale salmon, printed in dark ink.

| Source | Credit | What to look at |
| --- | --- | --- |
| [*Financial Times*, February 13, 1888](https://upload.wikimedia.org/wikipedia/commons/1/12/Financial_Times_1888_front_page.jpg) | Financial Times scan, [public domain](https://commons.wikimedia.org/wiki/File:Financial_Times_1888_front_page.jpg). | An ornate blackletter title over a narrow, ruled edition line. This issue predates pink paper. |
| [*The Financial News*, October 10, 1905](https://sammlungen.ub.uni-frankfurt.de/rothschild/download/webcache/1000/4301123) | Rothschild Collection, Universitätsbibliothek Johann Christian Senckenberg. [Digitization policy](https://sammlungen.ub.uni-frankfurt.de/wiki/digipolicy). | Boxed masthead ears and separate columns for prose and figures. |
| [*The Financier and Bullionist*, June 27, 1905](https://sammlungen.ub.uni-frankfurt.de/rothschild/download/webcache/1000/4301194) | Rothschild Collection, Universitätsbibliothek Johann Christian Senckenberg. | Small uppercase headings, narrow column rules, and compact quotation tables next to reports. |

- **Masthead.** The nameplate is set in UnifrakturMaguntia over an original drawn swash, with two ruled ears. The left one holds the numbered contents; the right one prints the reporting cutoff and flags a special edition.
- **Layout.** Ordinary reports sit in two pairs, in TeX Gyre Schola with centered capital headings and fine rules. The breaking headline runs across the page between heavy rules. Rules and links are dark.
- **Evidence.** Actual observations sit beside the analysis lead as a compact returns table with aligned figures, a shared percentage scale, and missing observations called out.
- **Omissions.** Ads, prices, and category marks are left out.

## Ottoman Official Gazette

An Ottoman gazette with a leafy title cartouche and dense, inked columns. The early *Takvim-i Vekayi* issues [1](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0001.pdf), [3](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0003.pdf), and [67](https://commons.wikimedia.org/wiki/File:Takvim-i_Vekayi_-_0067.pdf), digitized by Ankara University, show the leafy title device, ornamental type rules, tight columns, and ink showing through the paper.

- **Masthead.** The Ottoman Turkish label **جریده** (*cerîde*, gazette) sits in an original cartouche with the English masthead. The real issue turn sits beside the section tabs.
- **Type.** [Amiri](https://aliftype.com/amiri/) sets the label and display type. Its Naskh forms draw on the later Bulaq Press, and its Latin letters echo the stroke contrast while keeping English headings legible. TeX Gyre Schola sets the reports.
- **Rules and material.** Divisions have uneven ink pressure. The rag paper and a faint reverse impression run behind the entire issue.

## Brazilian Lithographic Weekly

An outlined lithographic weekly whose nameplate, hatched penwork, and faint stone impression come from the title work in Angelo Agostini's [*Revista Illustrada* no. 207](https://dami.museuimperial.museus.gov.br/dami/handle/acervo/4148) at Museu Imperial and [no. 231](https://commons.wikimedia.org/wiki/File:Revista_Illustrada_n231.pdf) from Brazil's National Library.

- **Masthead.** The frame and penwork are drawn for the newspaper, with a faint stone impression. The section menu and real issue details sit in the strip under the title.
- **Inside pages.** The inside pages of the references guide the close setting, upright and italic report heads, and thin divisions.

## Constructivist Journal

A constructivist journal whose condensed display type and large blocks of flat ink come from [*LEF* no. 2 (1923)](https://www.moma.org/collection/works/15160) and [no. 2 (1924)](https://www.moma.org/collection/works/15163) at MoMA.

- **Color.** Dark ink and green fill the nameplate and large report numbers.
- **Type.** The reports stay in compact serif type, as on the [inside pages of no. 1 (1923)](https://ruslitrev1917.imli.ru/source/periodicals/LEF/LEF-1923-01/).
- **Evidence.** In analysis, the bars share a percentage scale, and missing observations stay unfilled with a text label.

## Painted Procession Panel

A painted Greek panel where a shallow procession leaves open space for the masthead. *The Agora Dispatch*, for Ancient Greece, follows the [painted wooden Pitsa panel](https://www.searchculture.gr/aggregator/edm/mnam/000150-460811?language=en).

- **Painting.** Red, mineral blue, and dark ink follow a shallow procession across the panel.
- **Material.** The [companion panel](https://commons.wikimedia.org/wiki/File:Pitsa_panel_NAMA_16466_1.jpg) guides the breaks in the mottled gesso that expose the dark timber.
- **Labels.** Short Greek labels accompany the English section names.
- **Category marks.** Original painted signs distinguish the 11 headline categories. A lyre marks culture, a handled jar marks trade, and a sailing galley marks international news. Untagged reports get a small palmette.

## Zulu Letterpress Weekly

A Zulu letterpress weekly with a drawn isiZulu nameplate, for the Industrial and Modern eras. Its narrow slab lettering comes from the [first issue of *Ilanga lase Natal*, 10 April 1903](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_Ist_edition_Vol_1_No_1_p_1_c_1.pdf).

- **Nameplate.** The drawn isiZulu nameplate reads *Izindaba Zethu* (Our News). The English running title shares the ruled issue line with the turn.
- **Headings.** The [1919 inside page](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_April_25_1919_p_2_c_5.pdf) and [1920 inside page](https://emandulo.apc.uct.ac.za/collection/Fuze/Ilanga/ILN_Oct_1_1920_p_7_c_1.pdf) inform the mix of boxed, condensed, and serif headings over closely set reports.

## Voyager’s Chart

A pale sea chart where reports sit in open water between island contours and shoals. *The Voyagers’ Record*, for Renaissance and Industrial Polynesia, follows [Tupaia’s chart](https://teara.govt.nz/en/map/46867/tupaias-chart), the [1776 Forster copy](https://www.uni-potsdam.de/en/iaa-cult/staff/schwarz/tupaias-map), and the [1778 Forster and Faden chart](https://www.sl.nsw.gov.au/collection-items/chart-representing-isles-south-sea).

- **Material and layout.** Reports sit in the open water of a pale laid chart with the fold in the gutter. Island contours, shoals, and pen labels vary in scale.
- **Ornament.** A frigatebird, flying fish, shell, and dolphin occupy open spaces away from headlines and geographic marks. These original sketches draw on the practice of voyage notebooks such as [Sydney Parkinson’s](https://searcharchives.bl.uk/catalog/032-003410273).

## Central Daily Press

A Republican Chinese daily with a vertical brush nameplate and ruled story groups. This Modern and Atomic format for China follows the [1928 inaugural issue](https://commons.wikimedia.org/wiki/File:Central_Daily_News_%E4%B8%AD%E5%A4%AE%E6%97%A5%E5%A0%B1_1928.02.01.pdf) and [1945 front page](https://commons.wikimedia.org/wiki/File:Central_Daily_News_Front_page_1945-09-10.jpg) of *Central Daily News*.

- **Nameplate.** The stock title, *The State Affairs Daily*, prints as the hand drawn brush nameplate 國政日報 from a transparent PNG. Other titles use live type in its place.
- **Wide sheet.** On a continuous sheet above 850 px (the browser reader and the design preview), the stock nameplate stands in a tall right rail with the cutoff set vertically beside it and the section list below. Game exports keep a separate header strip instead, with the nameplate on the right and the issue register on the left.
- **Material and runner.** The short English runner is set in blackletter over ruled story groups on pale groundwood stock with short pulp fibers.
- **Type.** The type changes between headlines, deck, and copy, as in the reference. Compact Latin subsets of [WenKai](https://github.com/lxgw/LxgwWenkaiTC) and [Zhuque Fangsong](https://github.com/TrionesType/zhuque) set display text and reports. Broad, flared Latin capitals based on the stroke shapes of [clerical script](https://www.metmuseum.org/art/collection/search/36445) set the section tabs, the issue date, and breaking and analysis lead headlines.
