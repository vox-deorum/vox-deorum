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
| [Pecked Rock Panel](#pecked-rock-panel) | Scandinavian rock carving | Tanum 255 at Fossum |
| [Angular Script Leaf](#angular-script-leaf) | Early Islamic parchment and textiles | Met Qur'an leaf 37.99.2 |
| [Bazaar Print Weekly](#bazaar-print-weekly) | South and Southeast Asian label printing | Madras and Calcutta textile labels |
| [Rotogravure Weekly](#rotogravure-weekly) | Arabic illustrated weekly | *Ad-Dunya al-Musawwara*, 10 July 1929 |
| [Newsstand Photo Monthly](#newsstand-photo-monthly) | 1950s African picture magazine | *Zonk!* cover, October 1956 |
| [Silkscreen Poster Sheet](#silkscreen-poster-sheet) | Screen-printed wall sheet | Jesús Ruiz Durand, *¡Sácale el jugo a tu tierra!*, 1969 |
| [Carbon-Copy Typescript](#carbon-copy-typescript) | Samizdat typescript | *A Chronicle of Current Events* no. 22, 1971 |
| [Story Cards](#story-cards) | Mobile news stories | AMP Stories launch, 2018 |

## Handprint Shelter

An open rock face carries reports between shallow ledges, with hands stencilled in red ochre.

Sources: [Cueva de las Manos](https://commons.wikimedia.org/wiki/File:Cuevamanos1.JPG) for the clustered stencils (Maclemo, CC BY-SA 3.0), [El Castillo](https://commons.wikimedia.org/wiki/File:Panel_de_manos_de_la_cueva_del_Castillo.jpg) for the stone ledges (Gobierno de Cantabria, Gabinete de Prensa, CC BY 3.0 ES), and [Pettakere](https://commons.wikimedia.org/wiki/File:Hands_in_Pettakere_Cave.jpg) for the contrast of pigment and bare rock (Cahyo, CC BY-SA 3.0).

- **Material and ornament.** Pits and deep cracks cross the limestone, and irregular shelves separate the rows of stories. The hand stencils gather beside the nameplate and at the foot, leaving the writing field clear.
- **Type.** Hand lettering names the gathering place. Heavy Cinzel headlines stand above Vollkorn text.
- **Evidence.** Ochre bars show percentages. Missing observations have a label and no bar.

## Potsherd Dispatches

One broken pot, laid out where its pieces belonged: the title on the rim, and one report on each piece below it.

Sources: [two fragments of a column-krater at the Met](https://commons.wikimedia.org/wiki/File:Two_fragments_of_a_terracotta_column-krater_MET_DT344831.jpg) for pieces of different sizes lying in their places on the pot (CC0), [Agora ostraka](https://commons.wikimedia.org/wiki/File:Ostraka_in_the_Ancient_Agora_Museum_03.jpg) for their outlines (Dorieo, CC BY-SA 4.0), [letters from Arad](https://commons.wikimedia.org/wiki/File:Letters_Ink_Written_on_Pottery_%2843217168051%29.jpg) for the broken edges (Gary Todd, CC0), [the Met’s ostracon 30.8.242](https://www.metmuseum.org/art/collection/search/557643) for ink on clay (public domain), and [a Themistocles ostrakon](https://commons.wikimedia.org/wiki/File:AGMA_Ostrakon_Th%C3%A9mistocle_1.jpg) for scratches through dark glaze (Marsyas, CC BY-SA 2.5).

- **Material.** Dark gaps show the thickness of the fired clay. Pale lettering picks out the glazed fragment.
- **Layout.** The first report takes a large belly piece whose point pushes between two smaller ones, and the last takes the foot. A painted row of birds or an ibex fills the belly when its report is short. Narrow paper stacks the pieces.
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

- **Layout.** On wide paper two thick strands hang from one falling main cord and carry whole reports, one tied below the other. Reading goes down the first strand, then down the second. A curtain of plain cords parts them. A lead hangs alone above, and its cord carries the two strands.
- **Cords and knots.** Counted knots beside each headline give its number. Loose ends fan out where a strand ends early. The cord and knot conventions are original to Vox Deorum.
- **Missing observations.** In the analysis ledger, a frayed fibre end marks a missing record. It is styled with the evidence table, separately from the drawn cords.
- **Narrow paper.** At 760 px and below the cords share one gutter and peel away as each story ends. Long knots mark headlines and short knots mark paragraphs.

## Scented Court Letters

An East Asian court sheet built from what Chinese, Japanese, and Korean court papers share: uncoated sheets, open margins, dark brush ink, and vermilion seals. The design is offered to East Asian civilizations in the Classical, Medieval, and Renaissance eras; China, Japan, and Korea get the same selection bonus. All share the fallback title *Letters from the Capital*, which becomes *Letters from* the civilization's capital when the game supplies one.

| Source | What to look at |
| --- | --- |
| [Qing Grand Secretariat records](https://museum.sinica.edu.tw/en/exhibitions/32/), Academia Sinica | Dark writing and a square vermilion impression on a warm sheet with open margins. |
| [Fujiwara no Yukinari's letter, 1020](https://emuseum.nich.go.jp/detail?content_base_id=101325&content_part_id=001&content_pict_id=001&langId=en), Tokyo National Museum | Brush pressure and deliberate gaps in the writing. |
| [Kim Su-yeon's royal certificate, 1434](https://archives.go.kr/next/newmanager/archivesRestoreSupport04.do?detail_no=1), National Archives of Korea | Loose fibers, broad gaps around the writing, and a square red impression on the worn paper. |

- **Layout.** The first letter is written on the page itself. Each later one lies on its own torn, dyed sheet, over the one before and a step further right, so the earlier hems stay in view like the layered sleeves of a court robe. The dyed papers, white torn edges, small pines, and birds come from two pages of the *Thirty-Six Poets* anthology at Nishi Hongan-ji, the [Lady Ise](https://commons.wikimedia.org/wiki/File:36poets_ISE_ISIYAMAGIRE.JPG) and [Shigeyuki](https://commons.wikimedia.org/wiki/File:36poets_collection_SHIGEYUKI.JPG) volumes (public domain).
- **Material.** The dyes stay pale so the ink reads clearly, and fibers show around the writing.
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
- **Layout.** Reports stand in rows read left to right, each wide one beside a narrower one. A painted trail of hoofprints bends around them like an S and ends at a small herd. A lead stands alone above the trail. The winding order follows the serpentine lines some winter counts use.
- **Figures.** Tally strokes above each headline give its place in the order. Original painted animals stand where a short report leaves the skin open. They carry no assigned historical meanings.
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

A stitched hanging where each story is one length of the frieze, between stitched animal borders. [Stothard's engraving of the Bayeux Tapestry](https://commons.wikimedia.org/wiki/File:Stothard_Bayeux_29_30_Plate_7.jpg) prints lengths of it stacked down one page. The [Bayeux panorama](https://commons.wikimedia.org/wiki/File:Tapisserie_de_Bayeux_31109.jpg) shows the proportions, the [stitch detail](https://commons.wikimedia.org/wiki/File:Tapestry_by_unknown_weaver_-_The_Bayeux_Tapestry_(detail)_-_WGA24163.jpg) shows how thread fills a shape, and the [coronation panel](https://commons.wikimedia.org/wiki/File:Bayeux_Tapestry_scene29-30-31_Harold_coronation.jpg) shows how captions share the field with the sewn borders.

- **Layout.** A caption, the account, and an embroidered scene share each strip, and the scenes change sides on the way down. The lead gets a taller strip, and breaking news a madder red field.
- **Scenes.** The story's topic picks the scene, such as horsemen for war or a ship for foreign news, and a page does not repeat one. The scene shows the topic, not the event. A story picture takes its place.
- **Ornament.** The figures are drawn in ochre, faded red, and dark wool so the stitches follow them. Colored stitches also carry the analysis bars.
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

A Victorian illustrated weekly whose engraved waterfront and blackletter title form one masthead. The first three references are Library of Congress Prints and Photographs Division scans with no known restrictions on publication.

| Source | What to look at |
| --- | --- |
| [*The Illustrated London News*, first issue, 14 May 1842](https://www.loc.gov/pictures/item/95514551/) | An engraved skyline integrated with the title, one issue line, and modest report headings over tightly ruled columns. |
| [*Frank Leslie's Illustrated Newspaper*, 19 November 1859](https://www.loc.gov/item/2007683549/) | A main engraving with type set close around it. The portrait follows Martin M. Lawrence's photograph. |
| [*How Illustrated Newspapers Are Made*, 2 August 1856](https://www.loc.gov/pictures/item/98510934/) | Hatched shadows and small cuts inserted within columns. |
| [*The New York Herald*, 15 April 1865](https://commons.wikimedia.org/wiki/File:The_New_York_herald_(IA_newyorkherald18650415newy).pdf) (Wikimedia Commons) | Ruled columns with headlines stacked in one column and no line across the page. |

- **Masthead.** The original waterfront engraving and blackletter title read as one masthead at game width. On a phone, the title sits just above the full engraving. The masthead is permanent, so the paper keeps its character when the issue has no story engravings.
- **Layout.** One ruled line holds the issue details and section tabs when they fit, over Bodoni headlines and closely set Caslon copy. On wide paper whole stories stand in three ruled columns, read down each column in turn, and a page of two gives each story half the sheet. A story never continues in another column, so columns can end at different heights. A lead sets its headline over all three columns, in red capitals for war news. The votes stand on the short rule under each story, and there are no category icons.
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

- **Front rule.** The ordinary front announces its last story above the blackletter nameplate, since the first is already printed very large below. The breaking front moves its lead headline and deck there instead.
- **Edition and price.** Oval edition marks become boxed EXTRA stamps, and the one-cent price line carries the reader's tabs.
- **Layout.** The first story steps down in size, as in the left column of the 1912 page: a condensed poster headline, its first sentence as a deck, then body text. The headline takes the largest size that still ends level with the rail of short items on its right. When the rail cannot hold every story, the second runs under the first, so each column reads down. The body is flush left to keep word spacing even.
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
- **Layout.** On wide paper the first story is a splash panel with the second set into its corner, and the rest stand in tiers whose gutters never line up. Panels read left to right, then down. Each has a numbered corner, a caption box for the headline, a speech balloon for the report, and a drawn scene on its floor. A topic caption joins the number only when a story tag matches a news category. Wordless panels complete the second tier when there are two or three stories.
- **Material.** The halftone dots stay in the colored bands, and the news sits on quiet warm paper.
- **Recurring art.** The comic art lives in the parts of the page that always print. The sun looks over the splash panel, or bursts on a red sky for breaking news. The footer closes with a sleeping moon, and the earlier-report link takes the shape of a speech balloon.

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
- **Material.** Most of the copier dropout stays in solid blacks so the copy stays clear.
- **Layout.** Every story is a different scrap pasted over a photocopied gig crowd: a wide torn sheet, a newsprint cut, a ring binder leaf, a black cut with white type, and a pale slip. Scraps end where their copy ends, so empty space becomes picture. Headlines and text stay level. The crowd is an original drawing.
- **Category labels.** Each category label gets its own treatment by position, including an outlined word and a vertical strip.
- **Type.** [Courier Prime](https://quoteunquoteapps.com/courierprime/) sets the upright body, with dark underlined links. Heros and League Gothic set the pasted headlines, and the breaking headline is reversed out of toner.
- **Evidence.** The analysis table sits on a newsprint backing below the report.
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
- **Screen.** Each screen is recessed in a dark hood, with edge shadows, a soft reflection, and a fine raster showing the curve of the glass.
- **Layout.** The page is the painted console. The first story fills a large tube, the second and third run on smaller screens beside it across a rail of keys and dials, and later ones run on amber message displays along the foot. A plot of passes over a grid fills whatever the main tube's text leaves free. A breaking front lights the amber caution lamp and sets its lead in larger type.
- **Evidence.** The analysis table sits below its story's prose, with values aligned on the right and missing observations labeled in words.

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

- **Layout.** One straight diagonal cuts the wide page into green and black, and upright stories step down its two sides. The stepped blocks and the cut follow [*LEF* no. 4 (1924) and *Novyi LEF* no. 8 (1928)](https://monoskop.org/LEF). The ink fills the space a short story leaves. On narrow paper the cut shrinks to a two-ink band.
- **Color.** Dark ink and green fill the nameplate, the ground, and large report numbers.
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

A pale sea chart where the reader follows a ship's track from report to report. *The Voyagers’ Record*, for Renaissance and Industrial Polynesia, follows [Tupaia’s chart](https://teara.govt.nz/en/map/46867/tupaias-chart), the [1776 Forster copy](https://www.uni-potsdam.de/en/iaa-cult/staff/schwarz/tupaias-map), and the [1778 Forster and Faden chart](https://www.sl.nsw.gov.au/collection-items/chart-representing-isles-south-sea).

- **Layout.** Each report is a landfall on one inked track that runs from port to port down the page, as the tracks do on [Cook's *Chart of the Southern Hemisphere*, 1777](https://commons.wikimedia.org/wiki/File:James_Cook_-_A_Chart_of_the_Southern_Hemisphere_(1776).jpg). The dots along the track carry no data. On a phone it runs straight down the margin.
- **Material.** The water of the pale laid chart stays open beside each report. Island contours, shoals, a compass rose, a double canoe, and pen labels vary in scale.
- **Ornament.** A frigatebird, flying fish, shell, and dolphin occupy open spaces away from headlines and geographic marks. These original sketches draw on the practice of voyage notebooks such as [Sydney Parkinson’s](https://searcharchives.bl.uk/catalog/032-003410273).

## Central Daily Press

A Republican Chinese daily with a vertical brush nameplate and ruled story groups. This Modern and Atomic format for China follows the [1928 inaugural issue](https://commons.wikimedia.org/wiki/File:Central_Daily_News_%E4%B8%AD%E5%A4%AE%E6%97%A5%E5%A0%B1_1928.02.01.pdf) and [1945 front page](https://commons.wikimedia.org/wiki/File:Central_Daily_News_Front_page_1945-09-10.jpg) of *Central Daily News*.

- **Nameplate.** The stock title, *The State Affairs Daily*, prints as the hand drawn brush nameplate 國政日報 from a transparent PNG. Other titles use live type in its place.
- **Wide sheet.** On a continuous sheet above 850 px (the browser reader and the design preview), the stock nameplate stands in a tall right rail with the cutoff set vertically beside it and the section list below. Game exports keep a separate header strip instead, with the nameplate on the right and the issue register on the left.
- **Layout.** On wide paper a story's headline and its account meet at a right angle, so each story is an L and its neighbor fills the corner. A heavy frame bends round one L and a double frame round another, after the framed notice at the center of the lower half of the 1928 page. A lead's headline crosses the page, and in breaking news it takes the heavy frame.
- **Material and runner.** The short English runner is set in blackletter over ruled story groups on pale groundwood stock with short pulp fibers.
- **Type.** The type changes between headlines, deck, and copy, as in the reference. Compact Latin subsets of [WenKai](https://github.com/lxgw/LxgwWenkaiTC) and [Zhuque Fangsong](https://github.com/TrionesType/zhuque) set display text and reports. Broad, flared Latin capitals based on the stroke shapes of [clerical script](https://www.metmuseum.org/art/collection/search/36445) set the section tabs, the issue date, and breaking and analysis lead headlines.

## Pecked Rock Panel

A dark, ice-polished granite outcrop carries the news, and the rock's own cracks divide the stories. *The Landing Rock*, for Ancient northwestern, central and eastern European civilizations, takes its figures from Bronze Age carvings, chiefly in Bohuslän.

| Source | Credit | What to look at |
| --- | --- | --- |
| [Fossum, Tanum 255](https://commons.wikimedia.org/wiki/File:Tanum_255_fossum_ID_10160602550001_IMG_8645.JPG) (main guide) | Bjoertvedt, CC BY-SA 3.0 | Stained granite, deep joints, lichen, turf, and red figures with open rock around them |
| [Vitlycke ships](https://commons.wikimedia.org/wiki/File:Tanum_Vitlycke_unesco_IMG_4754_ships.jpg) | Bjoertvedt, CC BY-SA 3.0 | Ribbed double hulls, animal-head stems, kneeling paddlers |
| [Aspeberget, Tanum 12](https://commons.wikimedia.org/wiki/File:Tanum_12_Aspeberget_IMG_8712_id_10160600120001.JPG) | Bjoertvedt, CC BY-SA 3.0 | Heavy hulls with stub crew, stroke weight |
| [Vitlycke, 1877 plate](https://commons.wikimedia.org/wiki/File:H%C3%A4llristning_vid_Vitlycke_i_Tanums_socken_Bohusl%C3%A4n_(Montelius_1877_s162_fig234).jpg) | Oscar Montelius, public domain | Long line of cup marks, mixed ship sizes |
| [Achnabreck](https://commons.wikimedia.org/wiki/File:Achnabreck_cup_and_ring_marked_rock_-_geograph.org.uk_-_6710117.jpg) | Sandy Gerrard, CC BY-SA 2.0 | Cup-and-ring marks, joints meeting at angles |
| [Nämforsen](https://commons.wikimedia.org/wiki/File:N%C3%A4mforsen,_h%C3%A4llristningsomr%C3%A5de_-_KMB_-_16000300014694.jpg) | Bengt A. Lundberg, CC BY 2.5 | Unpainted ship in slanting light, pale veins |

The art, including the animals and the Peckline capitals, is original. Body text is a subset of Alegreya Sans (SIL OFL 1.1). Turf and the pairing of Swedish ships with Scottish cup-and-ring marks are design choices.

- **The red paint is modern.** At Tanum it was [added so visitors can see the carvings](https://en.wikipedia.org/wiki/Rock_Carvings_in_Tanum), a practice that has been criticized. Whether the carvings were colored in the Bronze Age is not known.
- **Vote hollows.** The middle of each lossless hollow is exactly `#1b191c`, the same as `--vd-vote-background`, so the game's square icon disappears into it. Change both together or neither.
- **Crew ships.** One stroke is 2%, the full deck is 100%, and an empty hull is a missing record. Narrower columns move the turn above the ship to keep strokes apart.
- **Sections and topics.** Each tab is a ship. The browser paints the open one red, while game pictures leave all grey under the game's gold line. Three or more sections use smaller boats and drop the elk. Congress shares the politics carving and religion shares the sun disc.
- **Open rock.** Beside each story picture, a neighbouring story with spare room gets the next of four figure groups (herd, spear fishers, plough team, footprints). The groups never get the pale patch of a story picture, so they are not mistaken for one.

## Angular Script Leaf

Wide parchment leaves lie on an indigo cloth, with headlines in a Latin face drawn after early Kufic writing. The art, textures and face are original Vox Deorum work; the sources below were studied and none is shipped.

| Source | Credit and terms | What it informs |
| --- | --- | --- |
| [Qur'an leaf 37.99.2](https://www.metmuseum.org/art/collection/search/449210), 9th to 10th century | The Met, public domain | Wide leaf, parchment and letter weight. No text or ornament is used. |
| [Textile 27.170.67](https://www.metmuseum.org/art/collection/search/448111), 11th century | The Met, public domain | Six-sided frames, leaping hare, colors and stepped weave |
| [Tiraz with gold 1982.109](https://clevelandart.org/art/1982.109), 1020 to 1035 | Cleveland Museum of Art, CC0 | Beasts walking between plants on indigo. Its writing was not copied. |
| [Bowl with bird 58.91](https://www.metmuseum.org/art/collection/search/451477), 10th century | The Met, public domain | The bird |
| [*Kitab al-Diryaq*, f. 15a](https://commons.wikimedia.org/wiki/File:Aflaghuras_preparing_an_antidote._Page_from_the_%22Kitab_al-Diryaq%22_(BNF_Arabe_2964_f.15a).jpg), 1199 | Public domain per Commons | Lead headline over vine scrolls in a red frame |
| [*Book of Fixed Stars*, Marsh 144](https://iiif.bodleian.ox.ac.uk/iiif/manifest/c1caa84c-f6d2-483f-9eb4-2439cccdc801.json) | Bodleian Libraries, CC BY-NC 4.0 | Red-ruled table and column rules |
| [Tax receipt, DOC 17](https://khalilicollections.org/collections/islamic-art/khalili-collection-islamic-art-tax-quittance-for-mir-ibn-bek-doc17/), 765 | Khalili Collections, permission needed to reuse | Clay seal and folds |
| [*Maqamat* ship, 1237](https://commons.wikimedia.org/wiki/File:Arab_ship_or_Indian_ocean_ship_from_13th_century_Maqamat_al-Hariri,_reproduced_in_1883_French_edition_of_Ajayib_al-Hind.jpg) | Public domain per Commons | Harbor picture |
| [Reem Kufi](https://github.com/aliftype/reem-kufi) Bold | SIL OFL | Outlines of the word أخبار |

- **Headline stretch.** Only a final letter whose stroke ends on the baseline is drawn out; s and r stay plain because a stretch at the top reads as an accent. Headlines need `white-space-collapse: break-spaces`, or the font stretches the last word of every line.
- **Arabic word.** The drawing covers the live word أخبار, which stays for assistive technology. It is typeset outlines, so do not redraw it. A reader of Arabic should still confirm it.
- **Ornament.** Gold drops, dot pyramids, roundels, marginal palmettes and similar marks are left out because they are Qur'an marks or sit close to them.
- **Leaves.** The first story continues the title leaf, even on a page without a lead. A story alone on a later leaf sets its headline beside the text. The game shows leftover stories as a pair and a single, where the prototype shared one leaf among three.
- **Game pictures.** Cloth and parchment are tied to the line between header and page, so keep header line heights in whole pixels or a seam can show. The dark hem under each tab holds the game's gold line.

## Bazaar Print Weekly

A popular weekly printed like an uncut sheet of bazaar labels, for India, Indonesia and Siam from the Industrial to the Atomic era. A market street in a garlanded frame carries the title, and every report is its own colour label.

The sources are for study only, and all shipped art is original.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [Madras](https://artsandculture.google.com/asset/MAFq-Q6wS6k8Yw) and [Calcutta](https://artsandculture.google.com/asset/MwGMUO2TmeeO0g) textile labels | Museum of Art & Photography, Bangalore. No reuse terms stated. | A picture in a decorated band that holds the name. |
| Matchbox labels, [imported](https://artsandculture.google.com/asset/early-imported-matchbox-labels/xAFYz83xDBLEng) and [Indian](https://artsandculture.google.com/asset/various-matchbox-labels-from-gautam-hemmadys-collection-unknown-artists/fwH8mNCuAdmYWA) | Gautam Hemmady collection. Rights reserved. | Many label patterns, sun rays and heavy frames. |
| [Matchbox label POP.32706](https://map-india.org/collections/cumulus/popular-culture/POP.32706/?id=63432) | Museum of Art & Photography. Rights reserved. | Drawn capitals and crayon shading. |
| [*Film Siam*, 1923](https://artsandculture.google.com/asset/film-siam-magazine-thai-film-archive/eQFpaxvusM3ylQ) | Thai Film Archive. No reuse terms stated. | The bead border. |
| [*Aboean Goeroe-Goeroe*, 1929](https://commons.wikimedia.org/wiki/File:PDIKM_695-05_Majalah_Aboean_Goeroe-Goeroe_Mei_1929.pdf) and a [woodcut, c. 1890](https://clevelandart.org/art/2003.118) | Wikimedia Commons, public domain; Cleveland Museum of Art, CC0. | The number and date line, and patterned cloth. |
| [Siamese women, c. 1900](https://commons.wikimedia.org/wiki/File:KITLV_-_50195_-_Lambert_%26_Co.,_G.R._-_Singapore_-_Siamese_women_-_circa_1900.tif), [boatman, 1866](https://commons.wikimedia.org/wiki/File:Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg), [postman, 1895](https://commons.wikimedia.org/wiki/File:Staged_photo_of_a_postman_in_Siam_1895.jpg) | Lambert & Co., KITLV, public domain; Wellcome, CC BY 4.0; unknown, public domain. | Dress and hair in the Thai street. |
| [Thai house](https://commons.wikimedia.org/wiki/File:Ruen_Thai_Chulalongkorn_06.23_(I).jpg), [joglo](https://commons.wikimedia.org/wiki/File:Joglo,_Rumah_Tradisional_Jawa_Tengah.jpg), [another joglo](https://commons.wikimedia.org/wiki/File:Rumah_Joglo_Tantya_Sudhirajati.jpg), [Minangkabau houses, c. 1895](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Adathuizen_van_de_Minangkabau_in_Singkarak_Sumatra%60s_Westkust_TMnr_60003610.jpg) | Supanut Arunoprayote, CC BY 4.0; Herusutimbul, CC BY-SA 4.0; Indonesiagood, CC BY 3.0; C. B. Nieuwenhuis, Tropenmuseum, CC BY-SA 3.0. | Roof shapes, curved boards and eaves. |
| Markets at [Wonokromo](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Koopvrouwen_op_de_markt_(pasar)_te_Wonokromo_Surabaya_Java_TMnr_10002411.jpg), [Plaosan](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Vrouwen_opweg_naar_de_markt_(pasar)_te_Plaosan_bij_Saradan_Madiun_Oost-Java_TMnr_10002892.jpg), [Senen](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Een_mandenverkoper_op_de_markt_%27Pasar_Senen%27_te_Jakarta_Java_TMnr_10002682.jpg) and Bandung ([1](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_Eierenkraam_op_de_markt_(pasar)_te_Bandung_Java_TMnr_10002431.jpg), [2](https://commons.wikimedia.org/wiki/File:COLLECTIE_TROPENMUSEUM_De_markt_pasar_baroe_in_Bandung._TMnr_60007195.jpg)) | Tropenmuseum, CC BY-SA 3.0. | Umbrellas, baskets, shoulder poles and back bundles. |
| [Java couple, 1865](https://commons.wikimedia.org/wiki/File:A_man_and_a_woman_(marrier_couple)_wearing_batik_sarongs_Or._27.264_-_photo_005_-_recto.tiff), [blangkon](https://commons.wikimedia.org/wiki/File:Ngayogyakarta-style_blangkon,_2015-05-17_04.jpg), [peci](https://commons.wikimedia.org/wiki/File:Songkok.jpg), [sarong](https://commons.wikimedia.org/wiki/File:Sarung_(hip_wrapper),_Indonesia,_Java,_Indramayu,_mid_20th_century,_cotton,_resist-dyed_-_Textile_Museum,_George_Washington_University_-_DSC09532.JPG) | Woodbury & Page, CC BY 4.0; Crisco 1492, CC BY-SA 4.0; Zarief1, CC BY-SA 4.0; Daderot, public domain. | Batik, caps and the triangle border. |
| [Borah Bazaar, Bombay](https://commons.wikimedia.org/wiki/File:Borah_Bazaar_Street,_Bombay_(5710936195).jpg) | Museum of Photographic Arts, no known restrictions. | Balconies, louvres and awnings. |

- **One shared street.** All three civilizations get the same masthead: a Thai house, Bombay shops, then a joglo and a Minangkabau house. Narrow paper uses a second, shorter drawing without the joglo. A title of three lines would cover much of the middle.
- **Four label patterns.** The patterns repeat by story position. The first picture label stands two rows tall on a wide page, a last unpaired label runs the full width, and pages with one or two stories have their own rules. Check all of these after changing the grid.
- **Category marks.** Each news category has a baked picture, with a marigold for an untagged story. The town mark shows shophouses, a water tower and a palm, so keep European towers and royal or religious buildings out of a redraw.
- **Plain tab foot.** The black tabs keep nothing printed along their lower edge, so the game's faint gold line shows. The yellow selected tab and hover color appear in the browser only.
- **Width.** The labels reach 12 px past the reader's content width on each side, using a negative margin. In the browser the frame stops short of the scrollbar; in the game it spans the full paper.

Type is Suez One, Amaranth Bold and Eczar, all under the SIL Open Font License ([Google Fonts](https://github.com/google/fonts/tree/main/ofl)).

## Rotogravure Weekly

An illustrated weekly in the manner of the Cairo picture magazines of the 1920s to 1950s, for Modern and Atomic. One deep blue-green ink carries the picture, type and drawings, with a flat tint around a ruled frame of bare paper.

| Source | License | Cue borrowed |
| --- | --- | --- |
| [*Ad-Dunya al-Musawwara* no. 8, 10 July 1929](https://commons.wikimedia.org/wiki/File:Cover_ad-dunya.jpg), Dar al-Hilal, scan by Translatio, University of Bonn; inside pages from [Bonn's volume](https://digitale-sammlungen.ulb.uni-bonn.de/ulbbnioa/7293906). Main guide. | Commons: public domain. Bonn: No Known Copyright. | Tinted sheet, ink color, ruled frame, small pen drawings, reversed label bars, three-square folio. |
| *Al-Musawwar*: [1927 and 1937 covers](https://egyptianstreets.com/2022/03/09/in-photos-al-musawar-magazines-iconic-cover-photos/) (AUC Rare Books), [1928, 1931 and 1956 issues](https://archive.org/details/AlMussawar) (Internet Archive) | None stated | Slanted heavy nameplate, shaded letters, boxed number and date, oval pictures. |
| [*Tehran Mosavvar* no. 438, 4 January 1952](https://commons.wikimedia.org/wiki/File:Tehran_Mosavvar_13301013-438.pdf) | Commons: public domain | Slanted, shaded lettering over a flat color. |
| [*Resimli Perşembe* no. 168, 9 August 1928](https://steemit.com/sports/@yasemin-gencer/102-today-in-1920s-turkey-9-august-1928-female-swimmers-in-1928-summer-olympics), scan posted by Yasemin Gencer | None stated; watermarked copy | Framed picture, ruled head, number and date at the corner. |

The art is original. Headlines use [Aref Ruqaa](https://github.com/alif-type/aref-ruqaa) and text uses [Markazi Text](https://github.com/BornaIz/markazitext), both SIL OFL.

- **Nameplate.** The fixed art reads الأسبوع المصوّر, "The Illustrated Week". The English title prints as live running title under it. Custom titles print as live type without the Arabic.
- **Two pictures, one sheet.** The header and page each paint their own tint, margins and fold. The header shows the end of the tint tile and the page starts at its top, so keep that alignment.
- **Cover story.** The first story of every page takes the full row, with or without a lead. Briefs then run three across, and a single leftover becomes a strip.
- **Votes and tabs.** `--vd-vote-background` must equal the box color inside the vote icons. In the game every tab stays dark under the game's gold line; only the browser turns the open tab to paper.
- **Topic drawings.** Eight drawings cover the topics: congress shares the globe, religion the gramophone, domestic the factory and politics the scales. Untagged stories get the ship. A short brief gets a larger drawing, which evens out the gaps in a row.

## Newsstand Photo Monthly

A 1950s African picture magazine: a brush nameplate on chrome yellow, cover lines beside one cut-out picture, and the other stories on newsprint inside. *Big Noise!* is for sub-Saharan civilizations in the Atomic era, and for those other than the Zulus in the Modern era.

References were used for study only and none is embedded. All are in copyright unless noted.

| Source | Credit and terms | What to look at |
| --- | --- | --- |
| [*Zonk!*, October 1956, cover](https://africasacountry.com/2023/02/remembering-a-pictures-worth) | National Library of South Africa, via Africa Is a Country. No reuse license found. | The main guide: yellow top and left strip, slanting brush nameplate, keylined panel, ray lines and cut-outs. |
| [*Drum*, February 1955, cover](https://assets.peoplesgdarchive.org/item/1658/drum-magazine-february-1955) | People's Graphic Design Archive. Rights with the publisher. | Hand-cut splinters and pasted paper patches. |
| [*Drum*, July 1955 and July 1956](https://www.messynessychic.com/2021/01/26/cover-girls-of-the-anti-apartheid/) and [West Africa, October](https://assets.peoplesgdarchive.org/item/2172/drum-magazine-west-africa-edition-1950s) covers | Bailey's archive, via Messy Nessy Chic and the People's Graphic Design Archive. | The arrow label used for the tabs. |
| *Drum* spreads, February and March 1953, in a [University of Cape Town thesis](https://open.uct.ac.za/bitstreams/9f51dd23-ca36-4a06-a9ae-3e643029909a/download) | Thesis scan, private study and noncommercial research only. | Headlines between double rules, margin stars and boxed advertisements. |
| [*Awa*, Dakar, May 1964](https://www.awamagazine.org/issuegallery/?issyear=1964&issmonth=05) | Digitized by IFAN. The site states a takedown policy and no open license. | Tan newsprint, script and slab headings mixed, black splintered blocks. |

The art is original to Vox Deorum. Besley, Rokkitt, Jost, Norican, Knewave and League Gothic are under the SIL Open Font License.

- **Cover figures.** The edition number picks the radio announcer, cyclist, drummer or trumpeter, and each section moves on by one. Any cover story without a picture or an evidence table gets one, and breaking news always gets the announcer, standing clear below the headline slab.
- **Header boundary.** The game shows the header on every section, so pictures and figures may break the cover's frame but must stay inside the page.
- **Full-width pages.** The cover, inside pages and roadside use negative margins to reach the paper edges. The page content keeps its measured width, which the exporter requires.
- **Tabs and votes.** In the game every tab is a cream arrow, and its gold line falls inside the black bar under it. Keep 11 px between rows of tabs and keep vote icons on the flat `#f8f0dc`.
- **Nameplate.** Only the title *Big Noise!* uses the drawn lettering. Other titles print in Knewave on the same blue plate, since black merges with the breaking headline slab.

## Silkscreen Poster Sheet

A print workshop's wall sheet in flat inks, for Mesoamerican civilizations and the Inca in the Modern and Atomic eras. A caller lifts a conch, and the sound rolls out as a scroll over a market town, its terraces and its maize.

The sources were studied only and none is embedded. The art is original to Vox Deorum.

| Source | Credit and reuse | What to look at |
| --- | --- | --- |
| [*¡Sácale el jugo a tu tierra!*, 1969](https://www.museoreinasofia.es/en/collections/artwork/sacale-el-jugo-tu-tierra-get-most-out-your-land) | Jesús Ruiz Durand. Museo Reina Sofía. In copyright, no reuse license. | Heavy slab title and flat sun. |
| [*El azúcar* and *190 años después*](https://www.museoreinasofia.es/en/collections/artist/ruiz-durand-jesus) | As above. | Dot screens, slab type over plain wide sans text. |
| [*Lucía*, 1968, and *El elefante y la bicicleta*, 1994](https://library.georgetown.edu/exhibition/screening-prints-fifty-years-cuban-cinema-posters-1959-2009) | Raúl Martínez; Eduardo Marin and Manuel Marzel. Images © Georgetown University, all rights reserved. | Wandering stencil edges, even ink, thick black key line. |
| [Sheet with four flyers, 1938](https://collections.lacma.org/node/207582) | Taller de Gráfica Popular. LACMA. License not confirmed. | The linocut alternative, not used. |

The sound scroll follows the Mesoamerican painted sign for speech and song. It, the stepped patterns and the platform are drawn from general knowledge, not from a checked source. Alfa Slab One (JM Solé) and Archivo (Omnibus-Type) are under the SIL Open Font License 1.1.

- **One mixed scene.** The snow peaks and terraces lean Andean, the platform and scroll lean Mesoamerican, so no single people is shown. The masthead is all CSS backgrounds on the header and needs the `edition` imprint.
- **Frame across two pictures.** The header prints the top of the frame and the page prints the sides and foot. The side pattern restarts at the join, and both boxes reserve 24 px for it (12 px on narrow paper).
- **Tabs in the game.** Each yellow ticket leaves 7 px of black below it so the game's gold line shows. It looks dim because the game draws it half transparent. The yellow underline for the current tab appears only in the browser.
- **Flat vote boxes.** Keep `--vd-vote-background` at `#f7f3e8` and the four reversed-thumb icon files. The game paints each icon as an opaque square.
- **Color run.** Story colors repeat every twelve stories, and a story alone in the last row spreads across it. Ring prints are dropped where an earlier-report link needs the foot.

## Carbon-Copy Typescript

An uncensored bulletin typed on onionskin, sewn at the edge and passed from reader to reader, with large letters built from rows of typed H's. It runs in the Atomic era for a government with the Order ideology whose happiness is below 50 percent.

Sources: [*A Chronicle of Current Events* no. 22, 1971](https://commons.wikimedia.org/wiki/File:Samizdat_Chronicle_of_Current_Events_No_22_Cover_and_pages.jpg) for the lower sheets, torn corner and contents line (Nkrita, CC BY-SA 4.0), [*The Trial of the Four*, 1968](https://commons.wikimedia.org/wiki/File:Samizdat_Pavel_Litvinov_Trial_of_The_Four_Cover.jpg) for typed-character titles and string (Nkrita, CC BY-SA 4.0), *Chronicle* [no. 15](https://commons.wikimedia.org/wiki/File:Samizdat_Chronicle_of_Current_Events_No_15_Trial_of_Natalya_Gorbanevskaya.jpg) and [no. 1](https://commons.wikimedia.org/wiki/File:Samizdat_Chronicle_of_Current_Events_No_01_Front_Cover.jpg) for uneven strikes, indents and punch holes (Nkrita, CC BY-SA 4.0), [*Chronicle of the Catholic Church in Lithuania* no. 12](https://commons.wikimedia.org/wiki/File:LKBkronika_KhronikaLitKatTserk12.jpg) for "When read, pass on!" (University of Toronto samizdat project, CC BY-SA 3.0), a [Cheboksary typescript page](https://commons.wikimedia.org/wiki/File:Страница_машинописи_Захаровой_Е.Ф..jpg) for pen underlining (Andber1898, CC BY-SA 4.0), and [*Z Dnia na Dzień*](https://commons.wikimedia.org/wiki/File:Z_Dnia_na_Dzień_(2).jpg) for typed columns (Aw58, CC BY-SA 4.0). None is shipped. The art is original, and the three fonts are adapted from [TT2020](https://github.com/ctrlcctrlv/TT2020) by Fredrick Brennan (SIL OFL 1.1), renamed as the license requires.

- **Paired paper offsets.** The header tiles paper, thread and lower sheets up from its foot, and the page tiles them down from its head. Both uses of `sewn.svg` keep -182px so the thread meets in the game.
- **Votes above the ink layer.** The vote box keeps `z-index: 2` and stories are not rotated. Otherwise the uneven-ink layer tints the box and pale squares show around the game's icons.
- **Carbon tabs.** Each scrap reaches below its button so the game's gold line lies on dark blue. Only the browser rings the open section in pencil.
- **First story.** It runs across the page under H-built letters even without a lead. Text stays in one column.
- **Typed evidence and type coverage.** Each x stands for 2%, and a missing record has none. The body and brief headline fonts cover English only; accented letters fall back to Courier.

## Story Cards

Each report is a portrait story card with progress segments, a topic sticker and a turn label, for the Information and Future eras. Wide paper shelves the cards as phones and opens the lead across a folding screen; narrow paper stacks them.

The sources are copyrighted and were studied only, with no open license found. All art in the design is original. Archivo and Young Serif are licensed under SIL OFL 1.1.

| Source | Credit | What to look at |
| --- | --- | --- |
| [AMP Stories launch, 2018](https://developers.googleblog.com/2018/02/amp-stories-bringing-visual.html) | Google and the publishers shown. | Phones side by side, progress segments, boxed topic labels, headlines on highlight strips. |
| [Instagram Type Mode, 2018](https://www.androidpolice.com/2018/02/01/instagram-adds-type-mode-stories/) | Instagram, via Android Police. | Text-only cards with a strong ground and their own lettering. |
| [WhatsApp text status, 2017](https://m.gsmarena.com/whatsapp_adds_textbased_status_updates-news-26882.php) | WhatsApp, via GSMArena. | Plain color grounds and round thumbnails. |
| [Snapchat Discover, 2015](https://thenextweb.com/news/snapchat-brings-curated-news-content-discover) | Snapchat, via The Next Web. | Sections picked from colored discs. |
| [Publisher story covers](https://amp.dev/about/stories/) | The Atlantic, Expansión and Wired. | Condensed capitals over flat art, copy on a solid panel. |
| [Web Stories template](https://wp.stories.google/) | Google. | Very large stacked headlines. |

- **Vote plate.** The thumbs have no words. They sit 4 px inside one flat plate that matches `--vd-vote-background`, so the game's square icons and green box stay clear of the rounded corners.
- **Tab bar.** White text is set on the bar, since the export makes tabs inherit their color. The game's gold line falls on the dark bar and looks muted bronze.
- **Wall.** The wide-paper wall is painted once behind header and page, so its grain has no seam between the two game pictures.
- **Shelves.** Briefs stand four to a row, or three for some counts, because paired cards lose their portrait shape. A lead without a picture or figures opens across a low shelf of its own when four briefs follow, so they fill the next one. Some other counts leave an open place on the last shelf.
- **Topics.** Labels, stickers and tab thumbnails follow story tags. Untagged stories print "News", the front tab always shows the newspaper sticker, and other tabs show their section's most common topic.
