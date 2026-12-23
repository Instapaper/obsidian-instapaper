# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- Plugin settings now appear in Obsidian's settings search.
- Updating article properties in existing notes now asks for confirmation, where you can choose to remove disabled properties.
- Minimum Obsidian version requirement updated to 1.13.0.

### Fixed

- Syncing no longer removes tags added in Obsidian.
- Invalid article property names are no longer saved.
- Updating existing notes no longer erases highlights when the template is missing `{{text}}`.
- Updating existing notes no longer alters highlights that contain `$`.

## [1.4.0] - 2026-11-28

### Added

- Notes now include an `instapaper-url` property linking to the article in Instapaper. Notes are matched to articles by this property, so they can be renamed or moved anywhere in the vault, articles renamed in Instapaper keep their existing note, and articles that share a title get separate notes. The first sync after upgrading adds the property to every existing note, which modifies each of them once.

### Changed

- The Instapaper access token is now kept in Obsidian's secure secret storage instead of the plugin's settings file. Existing tokens move automatically. Secrets aren't synced between devices, so each device needs to connect its own account.
- New note filenames omit characters that break Obsidian links (`^`, `[`, `]`) and collapse redundant whitespace. Existing notes keep their names.
- Minimum Obsidian version requirement updated to 1.11.4.

### Fixed

- Connecting a different Instapaper account now syncs that account's highlights from the beginning instead of continuing from where the previous account left off.

## [1.3.0] - 2026-09-26

### Changed

- Account connection now uses browser-based OAuth 2 device authorization instead of entering credentials directly.
- Added a "Sync now" button to the settings page.
- Improved notes folder renaming behavior in settings, and the setting now stays in sync when the folder is renamed elsewhere.

### Fixed

- Notes are no longer synced into a folder that exists on disk but isn't known to Obsidian, which made the folder and its notes invisible in the app. Sync now reports the problem instead of writing notes you can't see.
- Sync failures are now reported instead of being silently swallowed. The "Update" buttons in settings no longer claim to have updated notes when the sync failed, and the highlight template migration no longer disables its own retry button on failure.

## [1.2.1] - 2026-04-04

### Changed

- Build and package improvements

## [1.2.0] - 2026-03-04

### Added

- Block identifiers for highlights using Obsidian's block reference syntax (`^h{highlight_id}`).
- Customizable article properties: choose which properties to include and rename them to match your preferred naming scheme.
- Customizable notes templates: use [Mustache](https://mustache.github.io/) templates to fully control how highlights appear in your notes.

### Changed

- Minimum Obsidian version requirement updated to 1.11.0 for access to new API features.
