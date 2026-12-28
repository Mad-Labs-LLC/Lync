# Lync

Lync connects a project folder on your computer with Roblox Studio. You write scripts in the editor you like, keep models and data as files, and use git for all of it. When you save a file, it is in Studio about a second later. When you change a script or a model in Studio, you can save it back to its file. Lync can also build a place file without Studio, for example on a server that checks your game.

This is the Mad Labs version of [Lync by Iron Stag Games](https://github.com/Iron-Stag-Games/Lync). Both use the same project format. The [changelog](CHANGELOG.md) says what is new here. Lync is still in its alpha phase, so keep your project in git.

[Install](#install) · [Use](#use) · [The project file](#the-project-file) · [Lync and your place](#lync-and-your-place) · [Work together with git](#work-together-with-git) · [Settings](#settings) · [Build](#build) · [Update](#update) · [Work on Lync](#work-on-lync)

## Install

The easiest way is [Rokit](https://github.com/rojo-rbx/rokit). It picks the right file for your computer:

```
rokit add --global Mad-Labs-LLC/Lync
```

Or download the zip file for your computer from the [latest release](https://github.com/Mad-Labs-LLC/Lync/releases/latest), unpack it, and put the program into a folder on your `PATH`.

| Computer | File |
|---|---|
| Windows | `lync-<version>-windows-x64.zip` |
| Mac with an Apple chip | `lync-<version>-macos-arm64.zip` |
| Mac with an Intel chip | `lync-<version>-macos-x64.zip` |
| Linux | `lync-<version>-linux-x64.zip` or `lync-<version>-linux-arm64.zip` |

If you downloaded the file with a web browser, macOS blocks the program the first time you start it. Allow it in System Settings > Privacy & Security.

**The Studio plugin installs itself.** `lync serve` and `lync open` put it into Studio's plugins folder. Studio only loads plugins when it starts, so **close and reopen Studio after you have installed or updated Lync.** On Linux, Lync cannot know where that folder is: set `Path_RobloxPlugins` in the [settings](#settings) first.

`lync build` also needs [Lune](https://github.com/lune-org/lune) 0.10.5 or newer: `rokit add --global lune-org/lune`.

## Use

1. Go to your project folder in a terminal and run `lync serve`. If you have no project yet, try the [Sample](Sample) in this repository, in a new, empty place: it has a landscape and settings of its own.
2. Open the place in Studio. The Lync window opens by itself the first time. Later you show and hide it with **Lync Client** in the Plugins tab.
3. Type the port from your project file into the box at the top. It can stay empty when the port is 34873. Press **Sync**. If Studio asks whether Lync may connect to `localhost` and change scripts, allow both. This first sync puts the files over scripts, models and terrain that are in the place already, so read [Lync and your place](#lync-and-your-place) before you do it with a game of your own, and keep a copy of the place.

| Command | What it does |
|---|---|
| `lync serve [project]` | Syncs the project with Studio until you stop it with Ctrl+C |
| `lync open [project]` | The same, and opens the place of the project in Studio (Windows and Mac) |
| `lync build [project] [output]` | Builds a place or a model file |
| `lync fetch [project]` | Downloads the files listed under `sources` in the project file |
| `lync config` | Lists the settings and opens the settings file |
| `lync help`, `lync --version` | Lists the commands, says which version you have |

`[project]` is a project file, or a folder with a `default.project.json` in it. Without it, Lync takes the current folder. The exit code is 0 only when the command succeeded.

Good to know:

- **When the server stops or restarts**, the button says **Waiting**, and the plugin connects again by itself as soon as the server is back. That removes nothing from your place, and your unsaved changes stay. Press the button if you do not want it to connect.
- **When the project belongs to another place** than the one that is open, the first press on Sync only tells you so. Press it again if you mean it.
- **When you have already worked in the place** since you opened it, and a sync would remove objects that are in no file, or replace scripts and models that Lync has no notes about, the first press on Sync only tells you so. Press it again to go on. Empty folders do not count.
- **Several Studio windows** can use one server at the same time, as long as they are signed in to the same Roblox account.
- **In Team Create**, everybody shares one place. A first sync also removes what the others have built and not exported, and what one person's Lync changes shows up as an unsaved change in the window of another person who uses Lync. So let one person at a time sync. Studio saves such a place by itself every few minutes: closing it does not bring anything back, but Window > Version History does.
- **Ctrl+Z also takes back what Lync has just changed,** because that is a step in the undo history like yours. Press it again right away to go further back. When you stop, Lync brings the version of the files back after ten seconds. Your own unsaved changes are not touched by that, with one exception: what you have written in a script inside a model goes with the model when Ctrl+Z takes back the sync that brought it. Lync names such a model in the Output window. Press redo right away to get it back. Lync waits up to two minutes for that before it brings the version of the files back.
- **A place can connect by itself** when it opens: give Workspace the number attribute `__lync_port`. If its first sync would remove objects that are in no file, Lync names them in the Output window and waits until you press Sync. It does not wait for empty folders. The same happens when this version of Lync has never synced the place before. If you go on working before you press Sync, it asks once more, because then there may be more to lose. In a published place it does not ask you the same again before somebody saves the place.
- **Playtest Sync** in the toolbar also sends changed files into a running playtest, to its server side. **Save Terrain** saves the terrain of the place as a file for your project.

## The project file

`default.project.json` says which files go where:

```json
{
	"name": "My Game",
	"port": 34873,
	"experienceId": 1234567890,
	"placeId": 1234567890,
	"collisionGroups": "collisionGroups.json",
	"globIgnorePaths": [ "docs/**" ],
	"tree": {
		"Workspace": {
			"$path": "Assets/Workspace",
			"$properties": { "Gravity": 150 }
		},
		"ReplicatedStorage": {
			"$path": "Modules",
			"Settings": {
				"$className": "Configuration",
				"$attributes": { "MaxPlayers": 20, "Spawn": [ "Vector3.new(0, 10, 0)" ] }
			},
			"Promise": { "$path": { "package": "evaera/roblox-lua-promise", "type": "lua" } }
		}
	}
}
```

`port`, `experienceId`, `placeId` and `tree` are required. The IDs can be 0 until your game is published, but only with them Lync notices that you are about to sync into the wrong place. A value that JSON does not have is written as Luau in square brackets, like the `Vector3` above. When the project file and a folder both have something with the same name, the project file wins. You can change the project file while Lync is running. Only a new port, name or ID needs a restart. A new package is downloaded while everything else goes on, and Studio keeps the former version until the new one is there. Lync takes packages from the releases of a repository; a tag without a release is not enough.

`collisionGroups` names a file for the collision groups of the place. To begin with it, make a file that only contains `{}`, sync, and hold **Save** on `< collision group data >` in the Lync window.

For the terrain, use **Save Terrain** in the toolbar, put the file into your project folder and name it inside `Workspace`:

```json
"Terrain": { "$terrainRegion": [ "Terrain.rbxm", [ "Vector3int16.new(-32000, -32000, -32000)" ], true ] }
```

In `Terrain`, `$terrainMaterialColors` gives materials a color. If you take one out again, the place keeps the color until you change it in Studio.

| File | In Studio |
|---|---|
| A folder | A `Folder`, or the `className` in its `init.meta.json` |
| `.lua`, `.luau` | A `ModuleScript`, or another script when it starts with `--@script:server`, `--@script:client`, `--@script` or `--@localscript` |
| `init.lua`, `init.luau` | Turns the folder it is in into a script |
| `.rbxm`, `.rbxmx` | The model or other object that was saved in it |
| `.model.json` | Objects written as JSON |
| `.json`, `.yaml`, `.toml`, `.excel.json` | A `ModuleScript` that returns the data |
| `.csv` | A `LocalizationTable` |
| `.txt` | A `StringValue` |
| `Name.meta.json`, `.meta.yaml`, `.meta.toml` | Properties, attributes and tags for the script, model, `.txt` or `.csv` file `Name` next to it. `--@disabled` in a script wins over `Enabled` and `Disabled` here, and these in the project file win over both. |
| `Name.project.json`, or `default.project.json` in a folder | A project inside the project |

If a folder and a file next to it have the same name, what is in the folder goes into what the file becomes. Of several such files, the last one in alphabetical order is used. The terminal says what is used and what is not.

The documentation of the original Lync describes the whole format: [project file](https://iron-stag-games.github.io/lync/project-format/project/project-file), [packages](https://iron-stag-games.github.io/lync/project-format/project/packages), [downloads](https://iron-stag-games.github.io/lync/project-format/project/automated-downloads), [jobs](https://iron-stag-games.github.io/lync/project-format/project/automated-jobs), [scripts](https://iron-stag-games.github.io/lync/project-format/files/scripts), [meta files](https://iron-stag-games.github.io/lync/project-format/files/meta-files), [JSON models](https://iron-stag-games.github.io/lync/project-format/files/json-models) and [Excel tables](https://iron-stag-games.github.io/lync/project-format/files/excel-tables). Do not install Lync from there, because that is another program. What those pages call unavailable or unimplemented works here.

If you use git, put `sourcemap.json` and `.lync-packages` into your `.gitignore`. Lync makes both again when they are missing.

## Lync and your place

**The files decide.** Rename, move and delete synced things in your project folder, not in Studio. If you do it in Studio, Lync warns you, and the next change of the file puts the object back. If you save the place before that, the next first sync makes the object anew. With `$clearOnSync` it also removes the moved or renamed one, unless you have changed something in it.

What Lync cannot read, for example because permissions are missing or because a workbook is open in Excel on Windows, stays in Studio as it is. The terminal names it.

### The first sync, and what `$clearOnSync` removes

The first sync after you open a place brings it up to date with the files. After that, Lync only sends what changes.

**What somebody has changed in a synced script, in a model or in the terrain stays**, no matter when that was and whether Lync was running. Lync lists it, and you choose between Save and Revert, see [Unsaved changes](#unsaved-changes). Lync can tell this from notes that it leaves in the place.

**The first time this version syncs a place, there are no notes yet, so then the files win:** a script gets the text of the file with its name, a model is replaced, and so is the terrain if your project has one. Press Sync before you begin to work there, because what you have changed since you opened the place is in no saved version of it. Lync names in the Output window the scripts, models and terrain that it replaces. If something you need is among it:

1. Stop Lync. Otherwise a place that connects by itself is synced again as soon as it is open.
2. Close the place without saving, and open it again. Team Create saves by itself, so there you find the former version under Window > Version History.
3. Put what you need into the files of your project. Then start Lync again.

If you wrote a script in Studio that has the name of a file, rename it before you use Lync there for the first time.

Without `$clearOnSync`, Lync leaves everything alone that is not in your project. So you do not need `$ignoreUnknownInstances` from Rojo. Lync accepts it and only says that it has no effect.

A service or folder with `"$clearOnSync": true` in the project file belongs to the project completely. The first sync removes every object inside that is in no file, at every depth, and names those that did not come from a file. **That includes things you built in Studio that have no file yet**, and Ctrl+Z does not bring them back. While Lync is connected, its window lists them as [new](#unsaved-changes), so save them there before you close the place. If something you need is gone, stop Lync, close the place without saving, open it again, and export what you need before you start Lync again. That brings back what was in the place when it was last saved, not what you have built since then. In Team Create, use Window > Version History.

Inside such a service or folder, the first sync keeps:

- folders and scripts of your project. Attributes and tags that the project does not list are taken off them.
- models, unless their file has changed
- what somebody has changed in a synced script or model, also when its file is gone by now
- the camera, the terrain if your project has none of its own, and objects that Studio does not let anybody remove
- objects whose `Archivable` is off, for example helpers of other plugins. They are never saved with the place anyway

Everything else that your project defines there, for example a `ScreenGui` or a `Part`, is made anew, without what somebody changed on it in Studio. Without `$clearOnSync`, such objects stay as they are and only get what the project says about them.

### Unsaved changes

The Lync window lists the scripts and models that you changed in Studio, and the collision groups. Hold one of the buttons:

- **Save** writes your version to the file.
- **Revert** gets the version of the file back.
- **Ignore** takes the entry off the list. Your version stays for now, but the next change of the file or the next first sync replaces it. Only collision groups stay, and the next session lists them again.

**What you build in a folder of your project is listed, too**, for example as `New: Assets/Boat.rbxm`, if the folder has `$clearOnSync`, itself or from a folder or service around it. There the next first sync would remove it. **Save** makes the file, and from then on the object is synced like all others. A model or a Folder is one entry and becomes one file, whatever is in it. A script with nothing in it becomes a `.luau` file, and Lync writes the [first line](#the-project-file) into it that it needs. **Ignore** only takes the entry off the list for this session. The object needs a name that nothing else in the folder has, and that a file can have on every computer. If it does not, Lync says in the Output window what is wrong, and you rename the object and hold **Save** again.

If the file changes as well, Lync keeps your version and marks the entry: its name turns orange, with `(also changed on disk)` behind it where the window is wide enough, and **Save** becomes **Overwrite**. That button replaces the file with your version, **Revert** takes the file. If the file is deleted, your version stays in the place. If a new file cannot take over what you made, for example a `.json` file with the name of your script, your object stays as `Name (unsaved)`. Lync does not list these two any more, but no sync removes them. Export them if you need them, or else delete them. A model leaves the list by itself when it is again what it was, for example after you have shown a GUI for a moment.

**You can save the place with unsaved changes in it.** They stay there, and Lync lists them again in the next session. It also lists what somebody has changed in the place without Lync. But all of that is only in this place: your team gets it when you hold **Save**. New objects do not stay: the next first sync removes those that still have no file, so save them before you close the place.

The list does not know everything:

- **Some new objects are not in it:** those where your project has no `$clearOnSync`, because Lync leaves them alone there, those that are in no folder of your disk, for example in a synced script, and empty folders. If there are more than 100, it lists 100 of them. To make a file yourself, right-click an object in Studio, choose **Save to File** and put the file into your project folder. A file must hold exactly one object; put several into a Folder first. If you save a script as `.lua`, write its [first line](#the-project-file) into the script before that, for example `--@script:server`. Without it, the script becomes a ModuleScript and does not run any more.
- **A change in a model that was made without Lync** is only noticed when it is something that people usually set, such as sizes, colors, texts, attributes and tags. While Lync's plugin is in Studio, it notices everything.
- **Terrain is not in it.** If you have changed it, export it with **Save Terrain** over the file of your project. Until then Lync leaves the terrain of the place alone, also when the file changes, and says so in the Output window.
- Only models and the text of scripts are in it. Other changes, for example a tag on a script or a setting of Lighting, belong in a meta file or the project file. Where your project says something else, the next first sync takes them back.
- What comes from `.json`, `.yaml`, `.toml`, `.excel.json`, `.txt`, `.csv` and `.model.json` files is not in it either. Change the file: its next change replaces what you did in Studio. Only a JSON model in which you have built something stays, as `Name (unsaved)`.
- Lync cannot write `.rbxmx` files. Save such a model from Studio as `.rbxm`.

### What Lync leaves in a place

| Where | What it is for |
|---|---|
| `ServerStorage.__lync_manifest` | What Lync has put into the place, and from which version of which file. So the next first sync can skip what is the same, and it can tell what somebody has changed. If you delete it, save the place and open it again, that sync takes all files, also over unsaved changes. |
| Workspace attribute `__lync_last_sync` | What the first sync did and how long it took |
| Workspace attributes `__lync_active`, `__lync_active_port` and `__lync_active_state` | There while Lync is connected. Playtest Sync needs them. |
| Workspace attribute `__lync_syncing` | There while a first sync is running, so that other tools can wait for it |

They do nothing in the running game. A place made with `lync build` has none of them.

## Work together with git

If your project is in a git repository, Lync shows that in Studio, and artists can sort out merge conflicts there. It uses the git that is on your computer, or the one inside GitHub Desktop.

### The pill in the viewport

At the top right of the viewport, a small pill shows the branch that is checked out.

| | |
|---|---|
| `dev` | You have the newest version. |
| `dev ↓3` | There are 3 commits to pull. Without a number, there is something to pull, and Lync does not know yet how much. |
| `dev ↓?` | GitHub cannot be asked right now. Point at the pill to read why. |
| a red number | So many scripts and models are not saved to files. It is the number of entries in the Lync window, and it is gone when everything is saved. |
| `2 conflicts` in orange | You and somebody else changed the same files, see below. |
| `Finish the merge` in orange | You have decided about all of them, and one last step is left. Click it. |

Lync asks every 20 seconds whether there is something new (`GitCheckSeconds` in the [settings](#settings)), and notices at once when you pull, commit or change the branch. It never pulls by itself and changes nothing that you would see in git. **Status Pill** in the toolbar hides the pill and brings it back.

### A private project and GitHub Desktop

GitHub Desktop keeps its sign-in to itself. So if your project is private and git is not signed in on your computer in another way, Lync cannot ask GitHub, and the pill shows `dev ↓?`. But it follows what GitHub Desktop fetches, now and then by itself, and at once when you press **Fetch origin**. If there is something new, the pill shows the number after that, too.

To have the pill up to date all the time, Lync needs a token that may read the project. Whoever owns the project makes one for the team:

1. On GitHub, open **Settings > Developer settings > Personal access tokens > Fine-grained tokens** and press **Generate new token**.
2. As **Resource owner**, choose the account or organization that the repository belongs to. An organization may have to approve the token afterwards.
3. Under **Repository access**, choose **Only select repositories**, and only this repository.
4. Under **Permissions**, add **Contents** with **Read-only**. GitHub adds **Metadata** by itself. Nothing else is needed.
5. On the computer of each artist, enter the token in the settings file of Lync, and restart Lync:

```json
{
	"GithubAccessToken": "github_pat_..."
}
```

`lync config` opens this file. It is `%APPDATA%\Lync\lync-config.json` on Windows and `~/Library/Application Support/Lync/lync-config.json` on a Mac, or `lync-config.json` next to the program if there is one.

Whoever has the token can read this repository, and change nothing. So only give it to people who may read it anyway, and delete it on GitHub when it gets into other hands. It ends on the day that you choose for it. The pill then says that GitHub does not accept it any more, and everybody needs a new one.

### Merge conflicts

When you pull while you and somebody else have changed the same model, git cannot put the two versions together, because a model is no text. Lync can. This is what happens:

1. Git stops in the middle and waits. Nothing is lost, and the model in Studio stays as it was.
2. A few seconds later, a card in the viewport says so. **Fix now** opens a window. You can also click the pill at any time.
3. You decide about each file in the window. When you press **Keep both** or **Use this version**, Lync writes the new model into the file, tells git that this file is resolved, and Studio shows it. Lync never does that by itself, also not when both versions fit together.
4. **Finish the merge** makes the commit. Then push, so that the others get it.

For each file, the window shows one of these:

- **Both fit together.** You changed other things than the other person, so the new model has the work of both. Look at the picture and press **Keep both**. With several such files, **Keep both everywhere** does it for all of them.
- **A question for each thing that you both changed in different ways,** with a picture of your version and one of theirs. Click the one to keep. Turn the pictures with the mouse. Everything else is kept from both. In a small window there is no room for the pictures.
- **Only one of the two versions can be kept,** for example when one of you deleted the model.

You do not have to take all of one version. When there is more than one thing to decide in a question, each has a row below the pictures: on the left what you have done, on the right what they have done.

- Click what you want to keep. If you have both put something new in the same place, you can keep both.
- An orange dot shows what still needs a decision, and **Show next** goes there.
- Point at a row, and the pictures show what it is about. A click on a picture then takes that side for this row, and for the whole question again after **Show all**.
- A row with an arrow is a group: click its name to see what is inside, or click one of its sides to take that for everything in it.
- **Undo** takes your clicks back, one after the other. It is on the page where you made them.

What only one of you has changed is in the new model without a question. To leave some of that out, click the button that begins with **Also kept** on the last page of a file, or with **Kept** where both fit together. It shows the same rows for the whole file. If you take the side that has changed nothing, the change is left out.

A script inside a model is taken as a whole from one side, and so is a package of which you have two versions. Ask a programmer when both of you have changed the same one.

If the file changes while you are choosing, for example because you save the model from Studio, your choices stay. Only those about something that is different now are gone, and the window says how many.

Nothing is final before the last step: **Change my mind** opens a file again, and what you have changed in it since then stays. When all are sorted, press **Finish the merge**. What the others have made stays in the history of git, even if you did not choose it. So does what you had committed, except in a rebase. What you had not committed is gone when you drop it, and the window says so before. When a stash comes back, there is no last step, so each decision counts at once.

You can go on working meanwhile. If you save a model that is in conflict, that counts as a change of the version that is in Studio: yours after a normal pull, and the one of the others after a pull with a rebase. The window says so when it is not yours. What you save in other files is not part of the merge. If you pull with a rebase, Lync puts these files aside for the moment in which git makes a commit. A file that one of your next commits has changed as well only comes back when everything is finished. If both do not fit together then, the window asks once more.

Scripts and other text files are different: git writes both versions into the file, and somebody who writes code has to sort that out in an editor. After that, the file has to be marked as resolved: with `git add`, or with **Continue merge** in GitHub Desktop when nothing else is open. Until then Studio keeps the version from before, and the window waits for it. Only when one of you has deleted the file, you can choose here.

You can also do all of this in GitHub Desktop or a terminal, or give the merge up there. Studio follows. If you give it up, what you have saved from Studio meanwhile is still in the files, as a change that is in no commit. Only when there are other changes in a file by then, Lync leaves it alone, and the terminal says how to get what you had saved.

## Settings

`lync config` opens the settings, a file called `lync-config.json`. If there is one next to the program, Lync uses that. Otherwise it is in your own folder, where it survives updates:

- Windows: `%APPDATA%\Lync`
- Mac: `~/Library/Application Support/Lync`
- Linux: `~/.config/lync`

You only need the keys you want to change. Lync reads the file when it starts.

| Key | Default | What it does |
|---|---|---|
| `Debug` | `false` | Prints more, in the terminal and in Studio |
| `BindHost` | `""` | Who can connect. Empty or `localhost`: only this computer. `*` or `0.0.0.0`: every computer in your network. Or one address of this computer. The Studio plugin always connects to `localhost`. |
| `GenerateSourcemap` | `true` | Writes `sourcemap.json`, which gives editors such as VS Code with Luau LSP the types and paths of your game. `lync build` only writes it when there is none. |
| `GithubAccessToken` | `""` | A GitHub token for packages and updates, and for the pill when your [project is private](#a-private-project-and-github-desktop) and git is not signed in by itself. Without one, GitHub only answers 60 requests per hour, and private repositories do not work. |
| `GitCheckSeconds` | `20` | How often Lync asks whether there is something to pull, in seconds, while a Studio is connected. `0`: never. Then the pill only knows what you have fetched. |
| `AutoUpdate` | `false` | Installs a newer release when Lync starts, see [Update](#update) |
| `AutoUpdate_UsePrereleases` | `false` | Also installs releases that are marked as pre-release |
| `AutoUpdate_Repo` | `"Mad-Labs-LLC/Lync"` | Where updates come from |
| `AutoUpdate_LatestId` | `0` | Lync notes here which release it installed last |
| `Path_RobloxPlugins` | Studio's plugins folder | Where Lync puts its Studio plugin. You can use `%LOCALAPPDATA%` on Windows and `$HOME` on a Mac. Empty on Linux. |
| `Path_Lune` | `"lune"` | The Lune program for `lync build` |
| `JobCommands` | `{}` | The commands for the `jobs` in your project file, for example `{ "Export": "node export.js" }` |

## Build

```
lync build
lync build default.project.json Game.rbxl
```

The ending of the output file says what you get: `.rbxl` and `.rbxlx` are places, `.rbxm` and `.rbxmx` are model files with the services of your project in them. Such a file cannot be used as a model in another project, because a place has each service only once. Without an output file, Lync takes `build` from the project file, or the name of the project.

A missing file, folder or package, a file that cannot be read, and a property or value that does not exist end the build with an exit code other than 0, and the last good file stays. A few things exist only in Studio, for example scaled models. The build skips them and says so in a warning.

Smaller mistakes are only printed, and the build goes on without that part: a key that Lync does not know in a meta file or JSON model, an unknown `--@` line at the top of a script, two files with the same name, rows of a table that cannot be used, or Excel cells that show an error. So read what it prints, too.

### On a build server

List the tools in a `rokit.toml` in your project, so that everybody uses the same versions:

```toml
[tools]
lync = "Mad-Labs-LLC/Lync@0.32.0"
lune = "lune-org/lune@0.11.1"
```

A job for GitHub Actions:

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
    - uses: actions/checkout@v4
    - uses: CompeyDev/setup-rokit@v0.2.1
    - name: Build the place
      env:
        GITHUB_TOKEN: ${{ github.token }}
      run: |
        mkdir -p ~/.config/lync
        echo "{ \"GithubAccessToken\": \"$GITHUB_TOKEN\" }" > ~/.config/lync/lync-config.json
        lync build default.project.json Game.rbxl
```

The token is only needed for packages. Build servers share their addresses, so without one GitHub often refuses to answer.

## Update

The plugin in an open Studio stays the old one until you restart Studio. Update in this order:

1. In every open Studio, hold **Save** on each entry in the Lync window, and export new objects that it does not list. Then close Studio.
2. Stop Lync with Ctrl+C.
3. Install the new version. With Rokit: `rokit update --global lync` (without `--global` if Lync is in the `rokit.toml` of your project), then `rokit install`. Without Rokit: replace the program with the new one.
4. Start Lync. This also installs the new plugin.
5. Open Studio, and press Sync before you begin to work.

**From Alpha 31 or older:** that version does not list everything you have changed, for example a script that was changed only once, or a value that was deleted in a model. The new version has no notes yet, so its first sync replaces such changes. It names the scripts, models and terrain that it replaces, but it cannot say what of that was yours. So save a copy of each place with File > Save to File before step 1, and look there if something is missing. If you use Rokit, enter your settings again with `lync config`, because Alpha 31 had them in its own folder. Everybody who works in the same place has to update at the same time. If somebody has synced it with the old version in between, Lync lists files as changed that nobody has touched. Then hold **Save** on what is really yours, delete `ServerStorage.__lync_manifest`, save the place, and open it again. After that the files win over everything that is not saved to a file.

If the plugin says that the versions do not match, or only `HTTP 409`, you have skipped a step: save your work, then close and reopen Studio.

Lync can also update itself. Set `AutoUpdate` to `true`, and at every start it looks for a newer release, tries the new program, and only then replaces itself. Close Studio before you start Lync then. Leave the setting off if you use Rokit.

## Work on Lync

The server is in [`Lync`](Lync), the Studio plugin in [`Lync/RobloxPluginSource/Plugin.luau`](Lync/RobloxPluginSource/Plugin.luau). The other files next to it are modules of the plugin: the status pill, the window for merge conflicts, its pictures, and what they share. You need Node and Lune.

- After a change in the plugin, run `lune run Compile_Plugin.lua` and commit `Lync/Plugin.rbxm` as well.
- Run the tests with `npm ci` and `node --test` in the `Lync` folder. The finished programs contain Node 18.5, so newer functions of Node do not work in them.
- `Compile_Lync_Mac.sh` and `Compile_Lync.bat` make the programs. The one for Macs with Apple chips only works when it was made on a Mac.

To make a release:

1. Raise `VERSION` in `Lync/index.js` and in the plugin, and `version` in `Lync/package.json`. `Alpha 33` belongs to `0.33.0`. Always take a new Alpha number when the plugin has changed: that is how an open Studio notices that its plugin is old.
2. Compile the plugin, complete the changelog and push. Start the workflow "Upload Zip Files to Release" by hand to see whether everything works; it uploads nothing then.
3. Publish a release with the version as its tag, for example `0.33.0`, and mark it as a pre-release. The same workflow now tests, builds and uploads the files.
4. Try the files, then take the mark off. Only now do Rokit and the auto-updater offer the new version.

## License

[LGPL 2.1](LICENSE.md). Lync was made by Iron Stag Games.
