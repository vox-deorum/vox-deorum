# Newspaper reader assets

Vite copies this folder into the built reader (`vox-agents/dist-newspaper/`), and asset paths such as `assets/designs/steam-press-broadsheet/waterfront.svg` are relative to the served reader. Each asset is declared in one of two places, and its declaration names its license.

| Folder | Declared in | Contents |
| --- | --- | --- |
| `fonts/`, [`licenses/`](licenses/) | [`assets.ts`](../../../src/newspaper/renderer/assets.ts) | Shared fonts and their license texts. Licenses differ by font, for example OFL for Amiri, [CC0 for Bedstead](licenses/bedstead-CC0.txt), and the [GUST Font License](licenses/GUST-FONT-LICENSE.txt) for TeX Gyre Schola and Heros. |
| `families/<family>/` | [`assets.ts`](../../../src/newspaper/renderer/assets.ts) | Default vote icons for the `inscription`, `broadsheet`, and `feed` families. `families/zine/` is a vote style exception rather than a renderer family: it holds the three sets Cut-and-Paste Zine cycles through. |
| `designs/<design id>/` | The design's entry in [`newspaper/designs/`](../../designs/), or `assets.ts` for fonts and vote icons | One design's ornaments, illustrations, custom vote icons, and design-specific fonts with their licenses. |

For a font, follow the `licensePath` field in `assets.ts` to its shipped license text, which may be in `licenses/` or in a design folder. Design-declared assets are registered as `<design id>.<local id>`; for example, `steam-press-broadsheet.waterfront` is the Steam-Press Broadsheet masthead ornament. Each definition carries its own `license` and `attribution`, so check the declaration rather than assuming one license for the folder.

Some family and design artwork lives with the stylesheets in [`src/reader/families/`](../../src/reader/families/) (`fonts/`, `icons/`, `textures/`) and is bundled through CSS imports instead of this folder.

To add design artwork, follow [design assets](../../../../docs/developers/vox-agents/newspaper/reader/designs.md#design-assets).
