# SS13 DreamLens

**Explore your DreamMaker codebase visually, directly in Visual Studio Code.**

SS13 DreamLens is a development extension for Space Station 13 and BYOND projects, designed to simplify working with game assets, DMI sprites, object properties, and inheritance.

Developed by **Horizon-Dev-Team**.

## Features

### Smart Autocompletion
- Resource path autocompletion.
- Context-aware `icon_state` suggestions.
- Support for inherited icons and explicit `parent_type`.

### Inline Sprite Previews
- Preview sprites directly by hovering over variables in your DM code.
- View sprite dimensions, directions, and animation frames.
- Preview left-hand and right-hand sprites through `lefthand_file`, `righthand_file`, and `inhand_icon_state`.
- Compare both hand sprites side by side when hovering over `inhand_icon_state`, with DMI paths above and hand labels below.

![Inline sprite preview of a fire axe in DreamMaker code](media/screenshots/inline-preview.png)

### Object Inspector
- Explore statically resolved object properties.
- View variables grouped by their declaring type.
- Inspect inheritance chains.
- Navigate directly to variable declarations.
- Preview object sprites without leaving your code editor.

![Object Inspector showing inherited variables and the appearance of a flare](media/screenshots/object-inspector.png)

### Asset Browser
- Browse all discovered DMI assets in a dedicated sidebar.
- Explore icon states, directions, and frames.
- Search for DMI files across your project.
- Find static sprite references in your codebase.

### DMI Viewer
- Preview individual icon states.
- Switch between sprite directions.
- Play animations and inspect individual frames.
- Copy icon state names.

![Asset Browser and DMI Viewer showing the states of boxes.dmi](media/screenshots/dmi-viewer.png)

### Asset Diagnostics
- Detect missing icon files.
- Identify invalid static icon states.
- Display resource warnings directly in the VS Code Problems panel.

## Getting Started

1. Install SS13 DreamLens.
2. Open your SS13 project in VS Code.
3. Select your DreamMaker environment (`.dme`) if prompted.
4. Start exploring your codebase.

DreamLens works alongside SpacemanDMM and does not require game compilation or additional dependencies.

## Current Limitations

DreamLens is currently in early development. Object inspection and resource analysis are based on static DM declarations. Runtime-generated appearances, dynamic expressions, and full preprocessor evaluation are not currently supported.

**Built for the SS13 development community by Horizon-Dev-Team.**
