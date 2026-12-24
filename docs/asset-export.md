# Model export (Assets view)

Many games build their models in C# at runtime instead of shipping model files. For example, a game built entirely from code has no FBX or OBJ files at all. A file browser alone would show almost nothing for them. So the Assets view can also **export** the models a game builds, and show them in its 3D viewer next to the real files.

Model export needs Windows for now. On a Mac the view says so, and still shows the files under `Assets/` and what the code scan found.

## Models the view isn't showing yet

Unity can only export models it can find, and it can't find models that exist only as C# code. So the Assets view reads the project's C# (no Unity, nothing changes) and says when it finds code that builds models nobody exported: "Loomwork found code that builds about 40 models that aren't shown yet", with the list by feature folder.

**It's an estimate.** The scan looks for methods that return a `GameObject`, `Transform`, `Mesh` or a rig or parts type, and for `new Mesh`, `CreatePrimitive` and `AddComponent<MeshFilter>`. It leaves out tests, `Editor` folders, plugins, effects, UI and shared mesh helpers. Builders that a provider already reaches, or whose name matches an exported model, count as shown.

**"Show models built in code"** starts a normal quick change: a worker writes the provider described below for your game, and nothing changes until you merge it. After the merge, the view offers the export. If the game has a provider but the scan finds more, the button reads "Add the missing models".

## What happens when you press "Export models"

1. **Getting the project ready.** Loomwork uses its own worktree at `<worktree folder>\<project id>\_assets`, on a detached `dev`. That's not the main checkout (your open editor), and not `_integrate` (merges and builds use that one). The first time, it seeds `Library\` by copying from `_integrate\Library` when that exists, otherwise from the main checkout. That makes Unity's first import much faster.
2. **Exporting models.** Loomwork writes `Assets/Editor/LoomworkAssetExport.cs` into `_assets` only, and runs Unity through the shared Unity gate (free-RAM check, at most 2 Unity runs at once):

   ```
   Unity.exe -batchmode -quit -nographics -projectPath <_assets>
     -executeMethod Loomwork.LoomworkAssetExport.Run
     -loomworkOutput <userData>\assets\<project id>\export-new
     -logFile <_assets>\Logs\loomwork-asset-export.log
   ```

   Afterwards it removes the script (and its `.meta`) and resets the worktree to a clean `dev`. If the export runs longer than 20 minutes, Loomwork stops it.
3. On success the new models replace `<userData>\assets\<project id>\export\`, and Unity's log is kept there as `unity-export.log`. If the export fails, the previous export is kept and the view shows why. If Unity has no active licence on this computer, it says so: open Unity Hub, sign in, then try again.

## Where the models come from, in order

1. **Your code (the main source).** Any `public static` method named `LoomworkAssets`, with no parameters, in any loaded assembly, that returns `IEnumerable<KeyValuePair<string, Func<GameObject>>>`. The key is `"Area/Name"`: the area groups the model in the Assets view, for example `"Enemies/Frog Boss"`. Loomwork finds these by reflection, so **your game needs no reference to Loomwork**. It's only a naming convention.
2. **Prefabs** under `Assets/` (up to 300): each is instantiated, exported, then destroyed. The area comes from its folder, the same way as for files.
3. **Scenes** in Build Settings (up to 20 scenes, 200 objects in total): each root object that has renderers. The area is the scene's name.

## Adding models from code

"Show models built in code" writes this for you. By hand: put a class like this in an `Editor` folder, which keeps it out of player builds, for example `Assets/_Project/Scripts/Editor/EnemyModels.cs`:

```csharp
using System;
using System.Collections.Generic;
using UnityEngine;

public static class EnemyModels
{
    // Found by name. Loomwork calls it during an export, in batch mode.
    public static IEnumerable<KeyValuePair<string, Func<GameObject>>> LoomworkAssets()
    {
        yield return Model("Enemies/Frog", () => FrogBuilder.Build(boss: false));
        yield return Model("Enemies/Frog Boss", () => FrogBuilder.Build(boss: true));
    }

    static KeyValuePair<string, Func<GameObject>> Model(string key, Func<GameObject> build) =>
        new KeyValuePair<string, Func<GameObject>>(key, build);
}
```

Notes:

- There can be several providers, one per class. One small file per area works well.
- Each function builds one model and returns its root object. Loomwork runs them one at a time, so **if one throws, only that model is lost**. The view lists it with the reason.
- After each model Loomwork destroys it, along with anything else its function left in the scene. Every 25 models it also has Unity remove meshes, materials and textures nothing uses any more. Anything the game caches in a static field is kept.
- Keep keys stable. A model's key is how a change to it is previewed.
- Name child parts well ("Body", "Left Arm"). Their paths are kept in the exported file.
- Any assembly works, editor or runtime. If the folder belongs to an `.asmdef`, the method lives in that assembly. An `Editor` folder under a runtime `.asmdef` needs its own editor-only one.
- Edit-mode rules apply: `Awake`/`Start` don't run, so build the meshes directly (the same code your runtime builder calls).

### The older form

Providers that return `IEnumerable<KeyValuePair<string, GameObject>>` (models already built) still work, and so does the old method name `GreenlightAssets()`. The older form has one weakness: a method written with `yield return` can't go on after an exception, so **the first model that throws ends the list** and the ones after it are missing. The view says where it stopped. Switch to `Func<GameObject>` to fix that.

## What gets exported

Each model is written as one **GLB** (binary glTF 2.0) file by a small writer inside the script (no packages):

- the object and its active children, with their local transforms;
- mesh positions, normals and triangles for each submesh (skinned meshes are baked in their current pose);
- one material for each Unity material: base colour from `_BaseColor` or `_Color`, the base-colour texture, metallic and smoothness, and the emission colour when `_EMISSION` is on;
- UVs and vertex colours;
- where each part came from, in glTF `extras.loomwork`:
  - nodes: `{ "path": "Body/Leg L", "index": "0/3" }`. The path is the names below the model's root, and the index is the sibling numbers, which stay unique when two parts share a name. Both are `""` for the root;
  - materials: `{ "name": "Skin", "file": "Assets/Art/Skin.mat" }`. `file` is left out for materials made in code.

Unity is left-handed and glTF is right-handed, so x is mirrored and the triangle winding is flipped.

`manifest.json` lists the models:

```json
[{ "name": "Frog Boss", "area": "Enemies", "file": "Enemies-Frog Boss.glb", "triangles": 1200, "materials": 3, "source": "code" }]
```

`failures.json`, beside it, lists what couldn't be exported (`[]` when everything worked):

```json
[{ "key": "Props/Lamp", "source": "code", "reason": "NullReferenceException: Object reference not set to an instance of an object", "provider": "PropModels.LoomworkAssets" }]
```

`source` is `"code"`, `"prefab"` or `"scene"`. The Assets view shows exported models as `kind: "model"`, `source: "export"`, with paths like `export/Enemies-Frog Boss.glb`.

## Code

- Script, runner and failure messages: `app/src/main/engines/unity/assetExport.ts`
- Worktree, seeding and the export folder: `app/src/main/assets/service.ts`
- Finding code that builds models: `app/src/main/assets/codeScan.ts`
- The brief for "Show models built in code": `app/src/main/quick/modelsBrief.ts`
- The notice, the failure list, the virtual list and thumbnails: `app/src/renderer/src/views/assets/`
- Scanning `Assets/` and merging the manifest: `app/src/main/assets/scan.ts`
