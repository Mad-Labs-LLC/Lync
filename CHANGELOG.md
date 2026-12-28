# Changelog

Versions before Alpha 32 are described on the [releases page](https://github.com/Mad-Labs-LLC/Lync/releases).

## Alpha 32 (0.32.0)

**Before you update:** in every open Studio, save your changes to files and export new objects. Then close Studio, stop Lync, install the new version, start it, open Studio again, and press Sync before you begin to work. Keep a copy of every place: Alpha 31 does not list all changes, and the first sync after the update replaces what is not in the files. It names the scripts, models and terrain that it replaces, but it cannot say what of that was yours. A Studio that stays open keeps the old plugin, which cannot connect to this version and only says `HTTP 409`. Everybody who works in the same place has to update at the same time. If your Lync updates itself, switch that off until you have done this.

### Changed behaviour

These things work differently from what you may be used to.

- **Lync only answers your own computer.** Before, every device in your network could connect. Set `BindHost` to `*` if you need that.
- **A restart of the server is only a pause.** Studio keeps what it has, gets the files that changed meanwhile, and keeps your undo history. `$clearOnSync` only clears in the first sync after you open a place.
- **The plugin connects again by itself** when the connection was lost. The button says `Waiting` then; press it if you do not want that.
- **Your unsaved changes are no longer replaced** when their file changes. The entry turns orange, with `(also changed on disk)` behind the name where the window is wide enough, and you choose: **Overwrite** replaces the file, **Revert** takes it. If the file is deleted, your version stays in Studio, and no sync removes it. A script or model that you made in Studio is listed as well when a file with its name comes, and what a file cannot take over stays as `Name (unsaved)`.
- **Sync asks once more** when the project belongs to another place than the one that is open, and when you have already worked in the place and something of it would be lost. Empty folders do not count.
- **What somebody has changed in a synced script, in a model or in the terrain stays in the place,** also when that was in an earlier session or without Lync. Before, the first sync replaced it without a word. Now Lync lists it, and you choose Save or Revert. That begins with the second session: in the first sync after this update the files still win. Terrain is only named in the Output window: export yours with Save Terrain, or clear it to get the one of the file.
- **A place that connects by itself does not remove objects that are in no file.** It names them and waits for you to press Sync, and it asks once more when you go on working before you press it. Only for empty folders it does not wait. It also asks when Lync has no notes in it yet, so expect to press Sync once in each such place after this update.
- **A build with a mistake in it fails.** A missing file, folder or package, a broken data file or a wrong property now ends `lync build` with an exit code other than 0, and the last good place file stays. Before, some of these only printed a line. Properties that a build cannot store are named in a warning, and a text with a control character in it ends an `.rbxlx` or `.rbxmx` build, because nothing could open that file.
- **Every command ends with exit code 0 only when it succeeded.** That includes `lync serve` on a port that is in use.
- **Meta files next to models work, and so do `properties` in the meta file of a script.** Both were ignored before, so look through your meta files for old values.
- **A misspelled `$` key in the project file stops Lync,** for example `$Path`. The message says where it is. Before, it was ignored.
- **The project file wins** when it has something with the same name as a file or folder. Before, the file won.
- **Settings next to a `$path` count for everything,** also for scripts, models, packages and nested projects, not only for plain folders.
- **Backslashes in data files stay what they are.** Until now, a `\n` that was typed into an Excel cell, a YAML text or a TOML text (`\\n` in JSON) became a line break in the game. Now it arrives as the two characters `\` and `n`. Use a real line break: Alt+Enter in Excel, `\n` in JSON, a `|` block in YAML, `"""` in TOML.
- **Numbers as keys stay numbers** in tables from Excel and YAML: it is `Levels[1]` now, not `Levels["1"]`. The keys `"true"` and `"false"` in JSON files are text.
- **Lists from Excel have no empty entries for blank rows,** so they can be shorter. With `lastColumnKeyUsesIndices` and no header row, each row is a list: `row[1]` instead of `row["0"]`.
- **Translations keep spaces** at their beginning and end, and lines of a CSV file that start with `#` are rows.
- **Dates in TOML files arrive as text** instead of an empty table.
- **`.rbxmx` models cannot be saved from Studio any more,** because the file came out broken. Save them as `.rbxm`.
- **A job never runs twice at the same time.** If files change while it is running, it runs once more afterwards. It ends when Lync ends.
- **`Name` in `properties` is refused,** because Lync could not find such an object again. The name of the file or the entry counts.
- **Patterns in `globIgnorePaths` are read one by one.** Patterns that start with `!` and patterns that make no sense are reported and skipped.
- **The settings can be in a folder of your own,** where they survive updates. A `lync-config.json` next to the program still comes first. If you install Lync with Rokit, enter your settings once more after this update, because they were in the folder of the old version. `lync config` opens the new file.
- **`lync build` leaves a `sourcemap.json` alone that is there already,** because it may be the one of another project. It still writes one when there is none.
- **The auto-updater only installs newer versions.** It no longer replaces a build of your own with an older release.

### New

- The first sync is much faster. Files travel together, and scripts, models and terrain that have not changed stay in the place.
- Changes in the project file, also in nested ones, arrive while Lync is running. Only a new port, name or ID needs a restart.
- Several Studio windows can work with one server, and each gets every change.
- **A small pill in the viewport shows your branch,** how much there is to pull, and how many scripts and models are not saved yet. It is always up to date.
- **Merge conflicts in models can be sorted out inside Studio.** Lync puts the two versions together, object by object, and only asks about what both of you changed in different ways, with a picture of each. You can take one version as a whole, or choose piece by piece what to keep from each. See [Work together with git](README.md#work-together-with-git).
- A script or data file that git could not merge no longer reaches Studio with both versions in it. Studio keeps the version from before until somebody has sorted it out.
- New objects in folders with `$clearOnSync`, which the next first sync would remove, are listed as unsaved, and **Save** makes a file for each. Before, you had to export all of them by hand.
- Property values can be nested and can calculate, for example `ColorSequence.new{ ... }`, `CFrame.lookAt(...)`, `CFrame.Angles(0, math.rad(90), 0)`, `Vector3.zero` and `math.huge`.
- `lync --version` says which version you have. Lync also prints it when it starts.
- `lync fetch` can send `POST` requests and knows `http` addresses.
- On Linux, `lync serve` says that `Path_RobloxPlugins` has to be set, and `lync config` says where the settings file is. Before, both ended without a word.
- Mistakes in project, meta and data files are reported with the name of the file and in plain words.
- For our own game: SDRP Dev connects by itself, to port 34877, and Lync leaves the test windows of SDRP Autopilot alone.

### Fixed in Studio

- Folders, scripts and packages that disappear for a moment, for example when you switch branches or install packages again, come back in Studio.
- Deleting or renaming a folder no longer removes things with the same name one level higher.
- Changing the type of a script, or the class of a folder, keeps what is inside.
- Save only says that a file was saved when it was, never writes into another project, keeps Windows line endings, and cannot leave half a file behind when the disk is full.
- A saved script leaves the list of unsaved files, and what you change right after Save stays.
- The first change of a script that was just downloaded is noticed, and so are deleted and renamed values inside a model.
- Models that were changed while Lync was not connected are noticed.
- Renaming, moving or deleting something synced in Studio gives a warning, and a changed file no longer lands on top of another script.
- Ctrl+Z right after a sync no longer leaves Lync confused about what is in the place. It still takes back what Lync has just changed, and ten seconds later Lync brings the version of the files back.
- Collision groups that you save or pull arrive in every Studio. More than 32 groups are reported by name and do not stop the sync.
- A file that could not be downloaded is tried again, and one broken file no longer ends the sync.
- The Studio camera stays where it is during the first sync.
- What you remove from the project, such as an attribute, a tag or a property, also goes in Studio. Only the colors of terrain materials stay.
- Playtest Sync works again.
- Two Studio windows with different Roblox accounts no longer end the server. The second one is told why it cannot connect.

### Fixed in the project folder

- Large branch switches arrive in seconds.
- Changes in every meta file arrive while Lync is running, also next to `.txt` and `.csv` files and in the top folder of the project. A meta file counts again as soon as a mistake in it is corrected.
- Files named `Init.Meta.JSON` or similar work on Linux, and paths such as `./src` or `src/` are followed.
- Folders outside the project folder are followed, too.
- What is in a folder or file that cannot be read stays in Studio as it is, also when Lync is started meanwhile.
- What is in a folder stays when several files next to it have its name, and one message says what is used and what is not.
- A damaged model, for example one that a git rule has treated as text, no longer keeps Lync busy for ever. Lync names it, and `sourcemap.json` has all others.
- `$ignoreUnknownInstances` from Rojo no longer stops Lync. The former advice to use `$clearOnSync` instead was wrong, because that does the opposite.
- `--@disabled` in a script wins over `Enabled` and `Disabled` in its meta file, and the project file wins over both.
- Messages about unknown `--@` lines, about values that are written as a list of numbers, and about `BindHost`, the port and the plugins folder say what to change.
- Broken and circular links, hidden files from macOS (`._*`) and scripts with a byte order mark cause no trouble any more.
- A path marked as `optional` may be missing.
- `sourcemap.json` no longer loses parts or keeps old ones, and it is only written when it has to be.
- Jobs whose pattern starts with `/` run, and a job that fails says so.
- In projects with many other files, such as a website, Lync uses much less of the processor, because it only looks at files that belong to the game.

### Fixed in builds

- Studio opens a place again that was built from models of different ages. Roblox has renamed properties such as `PantsTemplate`, and Studio refuses a file in which both names are used ("Content property conflict on Pants"). The build now only writes the new ones.
- A built place has the lighting that the project says. Studio took it for an old place and converted it when opening it: another style, more brightness, and a filter over everything. It still does that when a project sets the old `Technology` of Lighting and nothing newer. Set `LightingStyle` instead.
- Scripts marked `--@disabled` stay off, and `Position`, `Orientation`, `WorldPivot`, `Health`, `Font` and similar properties arrive.
- Large whole numbers in attributes stay exact, and numbers for properties that hold whole ones are rounded as in Studio.
- Settings for models from files count for every property, for example the sound of a `Sound` or the picture of a `Decal`, also when it is set with `ColorMap`.
- File names with accents and other letters outside of English work.
- A gradient, fade or range that Studio refuses, and an object of a class that nobody can create, such as `Light`, end the build instead of getting into the place.
- Models from the 3D importer can have attributes from a meta or project file. Large whole numbers and endless numbers for them belong in the model file, and the build says so.
- A model file with a service in it, such as one that `lync build Model.rbxm` makes, ends the build when it is used as a model, because Studio does not load it either.
- Results of more than 2 GB can be written, and several builds at the same time no longer use up the network ports of the computer so soon.
- `[ "nil" ]` for a reference works, and in places so does a service that the project does not have, such as `game.ServerStorage`.
- Collision groups are the same as in Studio when the file names a pair twice, and `MaxDistance` of a sound keeps its value.

### Fixed in data files

- Line breaks, backslashes, quotation marks and keys such as `end` no longer break the module.
- CSV files can have line breaks and quotation marks in their texts, empty rows, `;` between the columns, and column names in small letters.
- Excel tables without a header, with the key 0, with empty rows or from old `.xls` files work, and a sheet that does not exist is an error.
- TOML 1.0 and merge keys (`<<`) in YAML work, and endless numbers (`.inf`, `inf`) in meta files arrive.
- When several rows have the same key, a CSV file uses the first and an Excel table the last, and Lync names the key. It also names Excel cells that show an error, such as `#REF!`.
- A named range is taken from the sheet it was made for, not from a copy of that sheet.
- A file that was not saved as UTF-8 is refused with a message. Before, its accented letters arrived broken. A script still arrives, and Lync says that its accents do not.

### Fixed in packages and updates

- Packages of the type `zip` work, and so do release tags with a slash.
- A failed or incomplete download is an error and is never saved. Lync then uses the version it already has. If a package from an earlier version looks incomplete, delete the folder `.lync-packages` once.
- A slow GitHub no longer holds up everything else while Lync is running, and when it does not find a package, the message says what that can mean.
- Two Lync commands at the same time no longer damage a package, the settings or the program.
- The auto-updater tries a new version before it installs it, and keeps the old one when something goes wrong.

### Releases

- The program for Macs with Apple chips is signed. macOS refuses to start the one from earlier releases. If your Lync only says `killed`, install this version by hand. The program you had before is next to it as `lync.temp`; renaming it back to `lync` works, too.
- Every release is tested before its files appear: the automated tests, the plugin, the signature, and a build of the Sample with the finished program.
- The Mac scripts of the Sample start, also in folders with a space in their path.
- The README describes this version of Lync. Before, it sent you to the original program.
