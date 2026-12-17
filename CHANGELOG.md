# Changelog

## 0.1.6

- Display both in-hand sprite previews side by side when hovering over `inhand_icon_state`, with DMI paths above and hand labels below.
- Preserve single-hand previews and omit missing or unresolved sprites without falling back to `icon_state`.
- Update the README with feature screenshots.

## 0.1.5

- Hover-only thumbnails for `lefthand_file` and `righthand_file`, using only the corresponding DMI and statically resolved `inhand_icon_state`. No fallback or sample sprite.
- Hovering `inhand_icon_state` shows both available hand previews with separate labels.
- Updated extension PNG and Activity Bar SVG to the supplied Cube2 artwork.

## 0.1.4

- Asset Browser displays full direction and frame labels (e.g. `1 dirs · 4 frames`).

## 0.1.3

- Compact Object Inspector layout: smaller header and sprite thumbnail, collapsible ancestry, inline variable filter, tighter variable rows and declaring-type headers.
- Inspector panel reuse and DMI viewer layout are unchanged.

## 0.1.2

- Renamed the extension to SS13 DreamLens, including its Marketplace ID, commands display category and UI headings.
- Object Inspector opens beside the code editor on first use and reuses the same panel for the requested type thereafter. The panel stays in its existing editor group.
- Stale asynchronous inspection requests and webview messages cannot overwrite newer inspections or reopen a closed panel.
- DMI preview behavior is unchanged.

## 0.1.1

- Asset Browser lists only discovered DMI files and their parent folders; refreshes discovery on file creation/deletion.
- Object Inspector groups resolved variables by declaring type, from subtype to ancestors, with compact separator-free rows and Open code links.
- Sprite previews reuse a single tab in the active editor group; the inspector also opens without splitting the editor.

## 0.1.0

Initial MVP: DMI state/path suggestions, sprite viewer, static inspector, asset tree, warnings and static type usage search.
