# Zebra

This extension lets the user assign colors to folders and files by name, workspace-relative path, or glob pattern. Files and sub-folders inside a matched folder inherit its color.

![Zebra icon](images/preview.jpg)

## Features

- Assign a color to a folder by name, wherever it appears in the workspace
- Target a specific folder using its workspace-relative path
- Target files using glob patterns, including file extensions
- Apply a folder's color to all of its descendants
- Use hexadecimal colors or a reusable manual color palette
- Give more specific paths priority over folder-name matches
- Update decorations when the configuration changes
- Apply file colors to their corresponding editor tabs
- Adds a **Copy Filename** command to the Explorer and editor tab context menus, including folders ([vsCode issue #301362](https://github.com/microsoft/vscode/issues/301362), *"Closed as not planned"*)

## Getting started

The first time Zebra finds no rules, it makes the user a one-time offer to add an example
that colors the folder `src`.

If the user accepts, the rule is saved in the workspace's
`.vscode/settings.json` (or the `.code-workspace` file for multi-root workspaces).

Nothing is added unless the user accepts and, once an answer is given, the user won't be asked again.

To add colors manually, see Configuration below.

Zebra also saves the color values for hex rules in `workbench.colorCustomizations`.
If the workspace has its own `zebra.folders`, they go in the workspace settings.
If the rules are only in the user settings, they go in the user settings, so that
projects are not modified.

## Configuration

Add a `zebra.folders` object to the vsCode settings. Each property maps a folder name or workspace-relative path to a color.

### Automatic colors

Use a six-digit hexadecimal color. Zebra assigns it to an available automatic color slot and manages the corresponding `workbench.colorCustomizations` entry.

```json
{
    "zebra.folders":
	{
        ".vscode"           : "#4682B4",
        "node_modules/.bin" : "#718C28",
        "src"               : "#C17A36"
    }
}
```

A folder-name rule such as `src` matches folders with that name anywhere in the workspace. A path rule such as `node_modules/.bin` targets that path relative to the workspace root and its descendants.

When multiple rules match, the most specific path rule takes priority over a folder-name rule.

Zebra supports up to 32 distinct automatic hexadecimal colors at a time. Repeated hexadecimal values share the same automatic slot.

### Manual palette colors

The user can also reference one of Zebra's 32 contributed palette color IDs. Define the actual color in `workbench.colorCustomizations`.

```json
{
    "zebra.folders":
	{
        "src"               : "zebra.color17",
        "node_modules/.bin" : "zebra.color3"
    },
	
    "workbench.colorCustomizations":
	{
        "zebra.color17" : "#718C28",
        "zebra.color3"  : "#4682B4"
    }
}
```

Manual palette IDs range from `zebra.color1` through `zebra.color32`. Zebra does not assign or change their color values.

Automatic slots (`zebra.auto1` through `zebra.auto32`) are managed internally by Zebra. The user does not need to reference them in `zebra.folders`.

## Path matching

- Use `/` to separate path components, for example `node_modules/.bin`.
- Paths are relative to the workspace folder.
- Matching is case-sensitive.
- A path rule matches the specified folder and everything below it.
- A folder-name rule matches that folder name wherever it occurs.
- A matching full path takes priority over a folder-name rule; among full paths, the longest match wins.

## Glob patterns

Use glob patterns to target individual files or groups of files.

```json
{
    "zebra.folders":
	{
        "*.js"              : "#4682B4",
        "app/release/*.apk" : "#718C28",
        "app/**/*.ts"       : "#C17A36"
    }
}
```

## Git-ignored files

When the built-in vsCode Git extension is enabled, Zebra checks matching resources against Git's ignore rules.

Git-ignored files are left undecorated by Zebra, preserving vsCode's default gray styling.

Git integration is optional. If Git is disabled or unavailable, Zebra continues to apply its colors normally.

## Installation

Install Zebra from a VSIX package:

1. Open the Extensions view in vsCode (`Ctrl+Shift+X`).
2. Open the Extensions view's `...` menu.
3. Select **Install from VSIX...**.
4. Choose the Zebra `.vsix` file.

## License

Zebra is released under the [MIT License](LICENSE).
